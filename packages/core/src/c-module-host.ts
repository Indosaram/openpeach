/**
 * Runs the native libraries of SwiftWasm apps next to the dev server: one process per launch of an
 * app, reached over HTTP by the page that runs it (`c-module-bridge.ts`).
 */

import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  C_MODULE_ENDPOINT,
  createFrameSplitter,
  readChunks,
  STILL_RUNNING,
  type CModuleLaunch,
} from './c-module-bridge.ts';
import { C_FRAME, CFrameReader } from './c-module-interface.ts';
import type { CModuleHostProgram } from './c-module-library.ts';

/** Enough of the process's last output to say why it stopped. */
const KEPT_LOG_CHARACTERS = 4_000;

export interface CModuleHostLimits {
  /** How long one request waits for a call to return before the page has to ask again. */
  waitMs: number;
  /** How long the library may take to answer at all. */
  answerMs: number;
}

const LIMITS: CModuleHostLimits = {
  // WebKit gives up on a synchronous request after 10.8 s (measured in WKWebView on macOS 27.2).
  waitMs: 5_000,
  // The page's main thread waits, and iOS ends an app whose main thread is busy for this long while
  // it launches ("time allowance of 19.97 seconds" in the report that Apple shows in "Addressing
  // watchdog terminations").
  answerMs: 20_000,
};

/** Where the callbacks of the library's own threads go. */
interface Events {
  /** Called when there are frames the page may not have. */
  send(launch: Launch): void;
  close(reason: string): void;
}

interface Launch {
  process: Bun.Subprocess<'pipe', 'pipe', 'pipe'>;
  /** The call in progress. The app's main thread waits for it, so there is only one. */
  call: { answer: PromiseWithResolvers<Uint8Array<ArrayBuffer>>; limit: Timer } | null;
  events: Events;
  /** Callbacks from the library's own threads that the page hasn't said it has. */
  posted: Uint8Array[];
  /** How many came before the first of them. */
  heard: number;
  log: string;
  /** Why the server ended the process, unless it ended by itself. */
  problem: string | null;
}

/** Data of the WebSocket that carries a launch's events. */
export interface CModuleSocketData {
  cModuleLaunch: {
    open(socket: CModuleSocket): void;
    heard(count: number): void;
    close(): void;
  };
}

type CModuleSocket = Pick<Bun.ServerWebSocket<CModuleSocketData>, 'send' | 'close' | 'data'>;

/** For the `websocket` option of a server that gives `handleCModuleRequest` its `upgrade`. */
export const cModuleSocketHandler = {
  open: (socket: CModuleSocket): void => socket.data.cModuleLaunch.open(socket),
  message: (socket: CModuleSocket, message: string | Uint8Array): void =>
    socket.data.cModuleLaunch.heard(Number(message)),
  close: (socket: CModuleSocket): void => socket.data.cModuleLaunch.close(),
};

export class CModuleHost {
  private readonly launches = new Map<string, Launch>();
  /** Launches whose pages haven't connected yet. Nothing runs for them. */
  private readonly expected = new Map<string, CModuleHostProgram>();

  constructor(
    /** The program of the app being served now, or `null` when its C modules need none. */
    private readonly program: () => CModuleHostProgram | null,
    private readonly limits: CModuleHostLimits = LIMITS
  ) {}

  /**
   * Starts the program and streams its events until the page goes away. With `socket`, the program
   * waits for `connect`, and the answer ends after its first frame.
   */
  open(socket = false): ReadableStream<Uint8Array> {
    const program = this.program();
    if (!program) throw new CModuleRequestError(404, "This app has no C library that runs next to the dev server");
    const id = randomUUID();
    const opened: CModuleLaunch = { launch: id, homeDirectory: program.containerDir, ...(socket ? { socket } : {}) };
    return new ReadableStream<Uint8Array>({
      start: (stream) => {
        const send = (frame: Uint8Array): void => {
          stream.enqueue(lengthPrefix(frame.length));
          stream.enqueue(frame);
        };
        send(new TextEncoder().encode(JSON.stringify(opened)));
        if (socket) {
          this.expected.set(id, program);
          stream.close();
          return;
        }
        let sent = 0;
        this.start(id, program, {
          send: ({ posted, heard }) => {
            for (const frame of posted.slice(sent - heard)) send(frame);
            sent = heard + posted.length;
          },
          close: () => stream.close(),
        });
      },
      cancel: () => this.end(id),
    });
  }

  /** The launch that a page's WebSocket starts, runs and ends, or `null` if none waits for one. */
  connect(id: string): CModuleSocketData | null {
    const program = this.expected.get(id);
    if (!program) return null;
    this.expected.delete(id);
    // One message at a time, so a page that is busy gets the rest at once instead of piling them up.
    let isSending = false;
    return {
      cModuleLaunch: {
        open: (socket) =>
          this.start(id, program, {
            send: ({ posted, heard }) => {
              if (isSending || posted.length === 0) return;
              isSending = true;
              socket.send(Buffer.concat([lengthPrefix(heard), ...framed(posted)]));
            },
            close: (reason) => socket.close(1000, reason),
          }),
        heard: (count) => {
          const launch = this.launches.get(id);
          if (!launch) return;
          isSending = false;
          forget(launch, count);
          launch.events.send(launch);
        },
        close: () => this.end(id),
      },
    };
  }

  private start(id: string, { executablePath, containerDir }: CModuleHostProgram, events: Events): void {
    const temporaryDir = path.join(containerDir, 'tmp');
    fs.mkdirSync(temporaryDir, { recursive: true });
    const launch: Launch = {
      process: Bun.spawn([executablePath], {
        cwd: containerDir,
        // The library runs for a page, and the server's own environment may have secrets in it.
        env: {
          HOME: containerDir,
          // Foundation on macOS asks the user database for the home directory unless this is set.
          CFFIXED_USER_HOME: containerDir,
          TMPDIR: temporaryDir,
        },
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'pipe',
      }),
      call: null,
      events,
      posted: [],
      heard: 0,
      log: '',
      problem: null,
    };
    this.launches.set(id, launch);
    void this.readFrames(id, launch);
    void this.readLog(launch);
  }

  /**
   * Sends a frame to the library and returns its answer, behind the callbacks its other threads made
   * before that. Returns `null` if it's still running; an empty frame then goes on waiting.
   *
   * `heard` is how many of those callbacks the page has. Without it the answer comes alone, however
   * long it takes.
   */
  async exchange(id: string, frame: Uint8Array, heard: number | null = null): Promise<Uint8Array<ArrayBuffer> | null> {
    const launch = this.launches.get(id);
    if (!launch) throw new CModuleRequestError(410, 'This launch of the library has ended');
    if (heard !== null) forget(launch, heard);
    if (frame.length > 0) {
      if (launch.call) throw new CModuleRequestError(409, 'The library is still answering another call');
      launch.call = this.startCall(launch);
      launch.process.stdin.write(lengthPrefix(frame.length));
      launch.process.stdin.write(frame);
      launch.process.stdin.flush();
    }
    if (!launch.call) throw new CModuleRequestError(409, 'The library has no call to answer');
    const { promise } = launch.call.answer;
    if (heard === null) {
      const answer = await promise;
      launch.call = null;
      return answer;
    }

    const wait = Promise.withResolvers<null>();
    const timer = setTimeout(() => wait.resolve(null), this.limits.waitMs);
    const answer = await Promise.race([promise, wait.promise]).finally(() => clearTimeout(timer));
    if (!answer) return null;
    launch.call = null;
    return Uint8Array.from(Buffer.concat(framed([...launch.posted, answer])));
  }

  private startCall(launch: Launch): NonNullable<Launch['call']> {
    const answer = Promise.withResolvers<Uint8Array<ArrayBuffer>>();
    // The process may end while the page is between two requests. The next one still gets the reason.
    answer.promise.catch(() => {});
    const limit = setTimeout(() => {
      launch.problem = `a function didn't return within ${this.limits.answerMs / 1_000} s`;
      launch.process.kill('SIGKILL');
    }, this.limits.answerMs);
    return { answer, limit };
  }

  /** Ends every launch, for when the server stops or serves another app. */
  close(): void {
    this.expected.clear();
    for (const [id, { events }] of this.launches) {
      this.end(id);
      events.close('the dev server ended it');
    }
  }

  /** As iOS ends an app: without asking a library that may be stuck. */
  private end(id: string): void {
    this.launches.get(id)?.process.kill('SIGKILL');
    this.launches.delete(id);
  }

  private async readFrames(id: string, launch: Launch): Promise<void> {
    const split = createFrameSplitter((frame) => {
      if (Number(new CFrameReader(frame).integer()) === C_FRAME.posted) {
        launch.posted.push(frame);
        return;
      }
      if (!launch.call) return;
      clearTimeout(launch.call.limit);
      launch.call.answer.resolve(frame);
    });
    await readChunks(launch.process.stdout, (chunk) => {
      split(chunk);
      // Once the page is gone its connection takes no more, and the process is about to end.
      if (this.launches.has(id)) launch.events.send(launch);
    });
    const exitCode = await launch.process.exited;
    const how = launch.problem ?? `its process ended (${launch.process.signalCode ?? `exit code ${exitCode}`})`;
    if (launch.call) {
      clearTimeout(launch.call.limit);
      launch.call.answer.reject(new CModuleRequestError(410, `${how}\n${launch.log}`));
    }
    // Still there: the process ended by itself, not because the page went away.
    if (this.launches.delete(id)) launch.events.close(how);
  }

  private async readLog(launch: Launch): Promise<void> {
    const decoder = new TextDecoder();
    await readChunks(launch.process.stderr, (chunk) => {
      launch.log = (launch.log + decoder.decode(chunk, { stream: true })).slice(-KEPT_LOG_CHARACTERS);
    });
  }
}

/** Drops the callbacks that the page has by now. */
function forget(launch: Launch, heard: number): void {
  launch.heard += launch.posted.splice(0, heard - launch.heard).length;
}

class CModuleRequestError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

export interface CModuleServer {
  timeout(req: Request, seconds: number): void;
  /**
   * `Bun.serve`'s own, when its `websocket` option passes sockets with `CModuleSocketData` to
   * `cModuleSocketHandler`. Without it, each page's events keep one of the browser's few connections busy.
   */
  upgrade?(req: Request, options: { data: CModuleSocketData }): boolean;
}

/**
 * Answers the requests of `openCModuleTransport`, or returns `null` for any other path.
 *
 * These requests run native code with the developer's rights, so the server's own host and origin
 * checks have to come first: `authorize` returns the refusal, or `null` to let the request through.
 */
export async function handleCModuleRequest(
  req: Request,
  server: CModuleServer,
  host: CModuleHost,
  authorize: (req: Request) => Response | null
): Promise<Response | null> {
  const url = new URL(req.url);
  if (!url.pathname.startsWith(`${C_MODULE_ENDPOINT}/`)) return null;
  const refusal = authorize(req);
  if (refusal) return refusal;
  const action = url.pathname.slice(C_MODULE_ENDPOINT.length);
  const launch = url.searchParams.get('launch') ?? '';
  if (action === '/events') {
    const data = host.connect(launch);
    if (!data || !server.upgrade?.(req, { data })) return new Response('Not a launch to connect to', { status: 400 });
    // Bun has answered already and doesn't send this.
    return new Response(null);
  }
  if (req.method !== 'POST') return new Response('Use POST', { status: 405, headers: { Allow: 'POST' } });

  // A library may have nothing to say for longer than an idle connection lives.
  server.timeout(req, 0);
  const headers = { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' };
  try {
    switch (action) {
      case '/open':
        return new Response(host.open(server.upgrade !== undefined), { headers });
      case '/exchange': {
        const heard = url.searchParams.get('heard');
        const answer = await host.exchange(launch, await req.bytes(), heard === null ? null : Number(heard));
        return new Response(answer, { headers, status: answer ? 200 : STILL_RUNNING });
      }
      default:
        return new Response('Not found', { status: 404 });
    }
  } catch (error) {
    if (!(error instanceof CModuleRequestError)) throw error;
    return new Response(error.message, { status: error.status });
  }
}

/** Each frame behind its length, as `createFrameSplitter` reads them. */
function framed(frames: readonly Uint8Array[]): Uint8Array[] {
  return frames.flatMap((frame) => [lengthPrefix(frame.length), frame]);
}

function lengthPrefix(length: number): Uint8Array {
  const prefix = new Uint8Array(8);
  new DataView(prefix.buffer).setBigUint64(0, BigInt(length), true);
  return prefix;
}
