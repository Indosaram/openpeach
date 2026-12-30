/**
 * Gives a SwiftWasm app the C functions of a library that runs in another process.
 *
 * Every function becomes a wasm import that copies its arguments out of linear memory, waits for
 * the library's answer, and copies what came back in. Callbacks run through the app's function
 * table: those made during a call before it returns, those from the library's threads as they arrive.
 */

import {
  C_FRAME,
  C_SCALAR_WASM_SIZE,
  CFrameReader,
  CFrameWriter,
  type CModuleInterface,
  type CResult,
  type CScalar,
  type CValue,
} from './c-module-interface.ts';

/** Path of the dev server's C module endpoint (`handleCModuleRequest` in `c-module-host.ts`). */
export const C_MODULE_ENDPOINT = '/api/c-modules';

/** One launch of the library's process. */
export interface CModuleTransport {
  /** Home directory of the process. The app uses the same path, so paths it passes on are valid there. */
  homeDirectory: string;
  /**
   * Sends a frame and blocks until the library's main thread answers with one. What its other
   * threads sent before the answer reaches the listener first, so a function that waits for its
   * worker returns after the worker's callbacks, as it does in one process.
   */
  exchange(frame: Uint8Array<ArrayBuffer>): Uint8Array;
  /** Delivers the frames of the library's other threads in order. */
  listen(onFrame: (frame: Uint8Array) => void, onEnd: (reason: string) => void): void;
}

export interface CModuleBridgeOptions {
  interface: CModuleInterface;
  transport: CModuleTransport;
  /** The instance's exports, once it exists. */
  exports: () => WebAssembly.Exports;
  /** Runs after a callback from one of the library's threads reached the app. */
  onPosted: () => void;
}

type WasmScalar = number | bigint;

export function createCModuleImports(options: CModuleBridgeOptions): Record<string, (...args: WasmScalar[]) => WasmScalar | undefined> {
  const { transport } = options;
  const module = options.interface;
  const memory = (): ArrayBuffer => (options.exports().memory as WebAssembly.Memory).buffer;
  const bytesAt = (pointer: number, count: number): Uint8Array => new Uint8Array(memory(), pointer, count);
  const allocate = (count: number): number => {
    // malloc(0) may be null, which would turn an empty buffer into a missing one.
    const pointer = (options.exports().malloc as (count: number) => number)(Math.max(count, 1));
    if (pointer === 0) throw new Error(`The app has no memory left for ${count} bytes from its C library`);
    return pointer;
  };
  const release = (pointer: number): void => (options.exports().free as (pointer: number) => void)(pointer);

  // The numbers the host gives out for pointers have 64 bits, so the app gets an address of its own
  // for each: never null, and never the address of anything else.
  const appHandles = new Map<bigint, number>();
  const libraryHandles = new Map<number, bigint>();
  const toAppHandle = (pointer: bigint): number => {
    if (pointer === 0n) return 0;
    let handle = appHandles.get(pointer);
    if (handle === undefined) {
      handle = allocate(1);
      appHandles.set(pointer, handle);
      libraryHandles.set(handle, pointer);
    }
    return handle;
  };

  /** Strings the library returned, by the address of the app's copy. */
  const returnedTexts = new Map<number, { pointer: bigint; bytes: Uint8Array }>();
  const appTexts = new Map<bigint, number>();
  const toAppText = (pointer: bigint, bytes: Uint8Array | null): number => {
    if (!bytes) return 0;
    const known = appTexts.get(pointer);
    const knownBytes = known === undefined ? undefined : returnedTexts.get(known)?.bytes;
    if (known !== undefined && knownBytes && equalBytes(knownBytes, bytes)) return known;
    const copy = copyIn(bytes, 1);
    returnedTexts.set(copy, { pointer, bytes: bytes.slice() });
    appTexts.set(pointer, copy);
    return copy;
  };
  const takeReturnedText = (copy: number, name: string): bigint => {
    if (copy === 0) return 0n;
    const text = returnedTexts.get(copy);
    if (!text) throw new Error(`${name} got a writable string that its library didn't return, without a length`);
    returnedTexts.delete(copy);
    if (appTexts.get(text.pointer) === copy) appTexts.delete(text.pointer);
    release(copy);
    return text.pointer;
  };

  const copyIn = (bytes: Uint8Array, trailingZeros: number): number => {
    const pointer = allocate(bytes.length + trailingZeros);
    const target = bytesAt(pointer, bytes.length + trailingZeros);
    target.set(bytes);
    target.fill(0, bytes.length);
    return pointer;
  };

  /** Copies a value out of the app. `values` and `slots` describe the parameters or fields it is one of. */
  const writeValue = (
    frame: CFrameWriter,
    values: readonly CValue[],
    slots: (at: number) => WasmScalar,
    at: number,
    name: string
  ): void => {
    const value = values[at]!;
    const raw = slots(at);
    const pointer = Number(raw) >>> 0;
    switch (value.kind) {
      case 'scalar':
        writeScalar(frame, value.scalar, raw);
        return;
      case 'text':
        frame.data(pointer === 0 ? null : textAt(memory(), pointer));
        return;
      case 'array': {
        const count = 'length' in value ? value.length : countIn(memory(), slots(value.countIndex), values[value.countIndex]!);
        frame.data(pointer === 0 ? null : bytesAt(pointer, count * C_SCALAR_WASM_SIZE[value.element]));
        return;
      }
      case 'inout':
        frame.integer(pointer === 0 ? 0 : 1);
        writeScalar(frame, value.scalar, pointer === 0 ? 0 : loadScalar(memory(), pointer, value.scalar));
        return;
      case 'handle': {
        const handle = pointer === 0 ? 0n : libraryHandles.get(pointer);
        if (handle === undefined) throw new Error(`${name} got a pointer that its library didn't return`);
        frame.integer(handle);
        return;
      }
      case 'returned-text':
        frame.integer(takeReturnedText(pointer, name));
        return;
      case 'record': {
        frame.integer(pointer === 0 ? 0 : 1);
        if (pointer === 0) return;
        const { fields } = module.records[value.record]!;
        const field = (index: number): WasmScalar => {
          const { offset, value: fieldValue } = fields[index]!;
          return loadScalar(memory(), pointer + offset, fieldValue.kind === 'scalar' ? fieldValue.scalar : 'ulong');
        };
        const fieldValues = fields.map((entry) => entry.value);
        fields.forEach((_, index) => writeValue(frame, fieldValues, field, index, name));
        return;
      }
      case 'callback':
      case 'context':
        frame.integer(pointer);
    }
  };

  /** Copies a value into the app and returns what the wasm function takes for it. */
  const readValue = (frame: CFrameReader, value: CValue, allocated: number[]): WasmScalar => {
    const keep = (pointer: number): number => {
      allocated.push(pointer);
      return pointer;
    };
    switch (value.kind) {
      case 'scalar':
        return readScalar(frame, value.scalar);
      case 'text':
      case 'array': {
        const bytes = frame.data();
        return bytes ? keep(copyIn(bytes, value.kind === 'text' ? 1 : 0)) : 0;
      }
      case 'handle':
        return toAppHandle(frame.integer());
      case 'context':
        return Number(frame.integer());
      case 'record': {
        if (frame.integer() === 0n) return 0;
        const { size, fields } = module.records[value.record]!;
        const pointer = keep(allocate(size));
        bytesAt(pointer, size).fill(0);
        for (const field of fields) {
          const raw = readValue(frame, field.value, allocated);
          storeScalar(memory(), pointer + field.offset, field.value.kind === 'scalar' ? field.value.scalar : 'ulong', raw);
        }
        return pointer;
      }
      case 'inout':
      case 'returned-text':
      case 'callback':
        throw new Error(`A C library can't pass a ${value.kind} to a callback`);
    }
  };

  const readResult = (frame: CFrameReader, result: CResult): WasmScalar | undefined => {
    switch (result.kind) {
      case 'void':
        frame.integer();
        return undefined;
      case 'scalar':
        return readScalar(frame, result.scalar);
      case 'handle':
        return toAppHandle(frame.integer());
      case 'text':
        return toAppText(frame.integer(), frame.data());
    }
  };

  /** Runs a callback in the app. `frame` is positioned after its kind. */
  const runCallback = (frame: CFrameReader): Uint8Array<ArrayBuffer> => {
    const callback = module.callbacks[Number(frame.integer())]!;
    const table = options.exports().__indirect_function_table as WebAssembly.Table;
    const fn = table.get(Number(frame.integer())) as (...args: WasmScalar[]) => WasmScalar;
    const allocated: number[] = [];
    const args = callback.params.map((value) => readValue(frame, value, allocated));
    const returned = fn(...args);
    allocated.forEach(release);

    const answer = new CFrameWriter();
    answer.integer(C_FRAME.result);
    if (callback.result.kind !== 'void') {
      writeValue(answer, [callback.result], () => returned, 0, 'A callback');
    }
    return answer.finish();
  };

  transport.listen(
    (bytes) => {
      const frame = new CFrameReader(bytes);
      frame.integer();
      runCallback(frame);
      // It may have arrived with an answer, in the middle of a call that the app has to finish first.
      queueMicrotask(options.onPosted);
    },
    (reason) => console.error(`[openpeach] The app's C library stopped: ${reason}`)
  );

  return Object.fromEntries(
    module.functions.map((fn, index) => [
      fn.name,
      (...args: WasmScalar[]): WasmScalar | undefined => {
        if ('unsupported' in fn) throw new Error(`OpenPeach can't call ${fn.name}: it ${fn.unsupported}`);
        const request = new CFrameWriter();
        request.integer(C_FRAME.call);
        request.integer(index);
        const slots = (at: number): WasmScalar => args[at]!;
        fn.params.forEach((_, at) => writeValue(request, fn.params, slots, at, fn.name));

        let answer = new CFrameReader(transport.exchange(request.finish()));
        while (Number(answer.integer()) === C_FRAME.callback) {
          answer = new CFrameReader(transport.exchange(runCallback(answer)));
        }
        const result = readResult(answer, fn.result);
        fn.params.forEach((value, at) => {
          const pointer = Number(args[at]) >>> 0;
          if (value.kind === 'inout') {
            const written = readScalar(answer, value.scalar);
            if (pointer !== 0) storeScalar(memory(), pointer, value.scalar, written);
          } else if (value.kind === 'array' && value.writable) {
            const written = answer.data();
            if (written) bytesAt(pointer, written.length).set(written);
          }
        });
        return result;
      },
    ])
  );
}

/** First frame of the `open` answer, as JSON. */
export interface CModuleLaunch {
  launch: string;
  homeDirectory: string;
  /**
   * Whether the library starts once the page connects a WebSocket to `<endpoint>/events`, and runs
   * until that closes. Otherwise it's running already, and the rest of the answer is its events.
   */
  socket?: boolean;
}

/** The launch this page is running. */
let pageLaunch: AbortController | null = null;

/**
 * Launches the library through the dev server that served the page. The launch lasts as long as the
 * page's connection to it. A page runs one app, so starting it again, as a hot reload does, ends the
 * launch before.
 */
export async function openCModuleTransport(endpoint: string = C_MODULE_ENDPOINT): Promise<CModuleTransport> {
  pageLaunch?.abort();
  const { signal } = (pageLaunch = new AbortController());
  const response = await fetch(`${endpoint}/open`, { method: 'POST', signal });
  if (!response.ok || !response.body) {
    throw new Error(
      `This app calls a C library that runs next to OpenPeach's dev server, which answered ${response.status}: ${await response.text()}`
    );
  }

  const opened = Promise.withResolvers<CModuleLaunch>();
  const heard = new HeardFrames();
  let streamed = 0;
  let receive = (frame: Uint8Array): void => {
    receive = (posted) => heard.add(streamed++, [posted]);
    opened.resolve(JSON.parse(new TextDecoder().decode(frame)) as CModuleLaunch);
  };
  const streamEnd = readChunks(response.body, createFrameSplitter((frame) => receive(frame)));
  streamEnd.then(() => opened.reject(new Error("The app's C library stopped before it started")), opened.reject);
  const { launch, homeDirectory, socket } = await opened.promise;
  const query = `launch=${encodeURIComponent(launch)}`;
  const { ended } = socket
    ? await openEventSocket(`${endpoint}/events?${query}`, signal, heard)
    : { ended: streamEnd.then(() => ITS_PROCESS_ENDED) };

  return {
    homeDirectory,
    exchange(frame) {
      let sent: Uint8Array<ArrayBuffer> | null = frame;
      for (;;) {
        // A C function returns to its caller, so this has to block. Only XMLHttpRequest can, and a
        // blocking one hands bytes over as text only: this charset keeps each in its low 8 bits.
        const request = new XMLHttpRequest();
        request.open('POST', `${endpoint}/exchange?${query}&heard=${heard.count}`, false);
        request.overrideMimeType('text/plain; charset=x-user-defined');
        request.send(sent);
        if (request.status === STILL_RUNNING) {
          sent = null;
          continue;
        }
        if (request.status !== 200) throw new Error(`The app's C library stopped: ${request.responseText}`);
        const frames: Uint8Array[] = [];
        createFrameSplitter((each) => frames.push(each))(
          Uint8Array.from(request.responseText, (char) => char.charCodeAt(0) & 0xff)
        );
        const answer = frames.pop()!;
        heard.add(heard.count, frames);
        return answer;
      }
    },
    listen(onFrame, onEnd) {
      heard.listen(onFrame);
      ended.then(onEnd, (error: unknown) => {
        if (!signal.aborted) onEnd(String(error));
      });
    },
  };
}

/** Status of an exchange whose call hasn't returned yet. The page sends an empty one to go on waiting. */
export const STILL_RUNNING = 202;

const ITS_PROCESS_ENDED = 'its process ended';

/**
 * Callbacks from the library's other threads, each numbered by its place among all of them. They
 * come with answers and with events, whichever is first, so some come twice.
 */
class HeardFrames {
  /** How many have arrived. The listener may still be running one of them. */
  count = 0;
  private readonly waiting: Uint8Array[] = [];
  private onFrame: ((frame: Uint8Array) => void) | null = null;

  add(firstNumber: number, frames: readonly Uint8Array[]): void {
    const fresh = frames.slice(Math.max(0, this.count - firstNumber));
    this.count += fresh.length;
    this.waiting.push(...fresh);
    this.deliver();
  }

  listen(onFrame: (frame: Uint8Array) => void): void {
    this.onFrame = onFrame;
    this.deliver();
  }

  /** Also runs inside a callback that calls the library: that call has to return after them all. */
  private deliver(): void {
    if (!this.onFrame) return;
    for (let frame = this.waiting.shift(); frame; frame = this.waiting.shift()) this.onFrame(frame);
  }
}

/**
 * Browsers open only a few connections to a server for all their tabs together, and WebKit may hold
 * back the end of a response that isn't over. Neither is true of WebSockets.
 */
async function openEventSocket(
  address: string,
  signal: AbortSignal,
  heard: HeardFrames
): Promise<{ ended: Promise<string> }> {
  const url = new URL(address, location.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(url);
  socket.binaryType = 'arraybuffer';
  const opened = Promise.withResolvers<void>();
  const ended = Promise.withResolvers<string>();
  socket.onopen = () => opened.resolve();
  socket.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
    // The number of its first frame, then the frames.
    const frames: Uint8Array[] = [];
    createFrameSplitter((frame) => frames.push(frame))(new Uint8Array(data, 8));
    try {
      heard.add(Number(new DataView(data).getBigUint64(0, true)), frames);
    } finally {
      if (socket.readyState === WebSocket.OPEN) socket.send(String(heard.count));
    }
  };
  socket.onclose = ({ reason }) => {
    opened.reject(new Error("The dev server refused the connection of the app's C library"));
    if (!signal.aborted) ended.resolve(reason || ITS_PROCESS_ENDED);
  };
  signal.addEventListener('abort', () => socket.close());
  await opened.promise;
  return { ended: ended.promise };
}

export async function readChunks(stream: ReadableStream<Uint8Array>, onChunk: (chunk: Uint8Array) => void): Promise<void> {
  const reader = stream.getReader();
  for (let read = await reader.read(); !read.done; read = await reader.read()) onChunk(read.value);
}

/** Cuts a byte stream into frames, each behind an 8-byte length. */
export function createFrameSplitter(onFrame: (frame: Uint8Array<ArrayBuffer>) => void): (chunk: Uint8Array) => void {
  /** The bytes that don't make a frame yet are at the start; the rest is room for more. */
  let pending = new Uint8Array(0);
  let count = 0;
  return (chunk) => {
    if (count + chunk.length > pending.length) {
      const grown = new Uint8Array(Math.max(count + chunk.length, pending.length * 2));
      grown.set(pending.subarray(0, count));
      pending = grown;
    }
    pending.set(chunk, count);
    count += chunk.length;
    const view = new DataView(pending.buffer);
    let at = 0;
    while (count - at >= 8) {
      const length = Number(view.getBigUint64(at, true));
      if (count - at - 8 < length) break;
      onFrame(pending.slice(at + 8, at + 8 + length));
      at += 8 + length;
    }
    pending.copyWithin(0, at, count);
    count -= at;
  };
}

/** A count is a number, or for a capacity a pointer to one. */
function countIn(buffer: ArrayBuffer, slot: WasmScalar, count: CValue): number {
  if (count.kind !== 'inout') return Number(slot);
  const pointer = Number(slot) >>> 0;
  return pointer === 0 ? 0 : Number(loadScalar(buffer, pointer, count.scalar));
}

function textAt(buffer: ArrayBuffer, pointer: number): Uint8Array {
  const bytes = new Uint8Array(buffer);
  return bytes.subarray(pointer, bytes.indexOf(0, pointer));
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, at) => byte === b[at]);
}

function writeScalar(frame: CFrameWriter, scalar: CScalar, value: WasmScalar): void {
  if (scalar === 'f32' || scalar === 'f64') frame.float(Number(value));
  else frame.integer(narrow(scalar, BigInt(value)));
}

function readScalar(frame: CFrameReader, scalar: CScalar): WasmScalar {
  if (scalar === 'f32' || scalar === 'f64') return frame.float();
  const sent = frame.integer();
  const value = narrow(scalar, sent);
  // `long` and `size_t` are wider in the library than here.
  if ((scalar === 'long' || scalar === 'ulong') && BigInt.asUintN(64, value) !== sent) {
    const passed = scalar === 'long' ? BigInt.asIntN(64, sent) : sent;
    throw new Error(`The C library passed ${passed}, which doesn't fit into the app's 32 bits`);
  }
  return scalar === 'i64' || scalar === 'u64' ? value : Number(value);
}

/** wasm passes narrow and unsigned integers as signed 32-bit ones, so the sign has to be put right. */
function narrow(scalar: CScalar, value: bigint): bigint {
  const bits = C_SCALAR_WASM_SIZE[scalar] * 8;
  const isSigned = scalar === 'char' || scalar === 'long' || scalar.startsWith('i');
  return isSigned ? BigInt.asIntN(bits, value) : BigInt.asUintN(bits, value);
}

function loadScalar(buffer: ArrayBuffer, pointer: number, scalar: CScalar): WasmScalar {
  const view = new DataView(buffer, pointer, C_SCALAR_WASM_SIZE[scalar]);
  if (scalar === 'f32') return view.getFloat32(0, true);
  if (scalar === 'f64') return view.getFloat64(0, true);
  if (view.byteLength === 8) return narrow(scalar, view.getBigUint64(0, true));
  const raw = view.byteLength === 1 ? view.getUint8(0) : view.byteLength === 2 ? view.getUint16(0, true) : view.getUint32(0, true);
  return Number(narrow(scalar, BigInt(raw)));
}

function storeScalar(buffer: ArrayBuffer, pointer: number, scalar: CScalar, value: WasmScalar): void {
  const view = new DataView(buffer, pointer, C_SCALAR_WASM_SIZE[scalar]);
  if (scalar === 'f32') view.setFloat32(0, Number(value), true);
  else if (scalar === 'f64') view.setFloat64(0, Number(value), true);
  else if (view.byteLength === 8) view.setBigInt64(0, BigInt.asIntN(64, BigInt(value)), true);
  else if (view.byteLength === 4) view.setUint32(0, Number(value) >>> 0, true);
  else if (view.byteLength === 2) view.setUint16(0, Number(value) & 0xffff, true);
  else view.setUint8(0, Number(value) & 0xff);
}
