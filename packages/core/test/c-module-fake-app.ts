import { createCModuleImports, type CModuleTransport } from '../src/c-module-bridge.ts';
import type { CModuleInterface } from '../src/c-module-interface.ts';

/** Stands in for a compiled app: memory, an allocator that never reuses, and functions to be called back. */
export class FakeApp {
  readonly memory = new WebAssembly.Memory({ initial: 256 });
  readonly functions: Array<(...args: number[]) => number | void> = [() => {}];
  readonly library: ReturnType<typeof createCModuleImports>;
  private next = 8;

  constructor(moduleInterface: CModuleInterface, transport: CModuleTransport) {
    const exports = {
      memory: this.memory,
      malloc: (count: number) => this.allocate(count),
      free: () => {},
      __indirect_function_table: { get: (index: number) => this.functions[index] },
    } as unknown as WebAssembly.Exports;
    this.library = createCModuleImports({ interface: moduleInterface, transport, exports: () => exports, onPosted: () => {} });
  }

  allocate(count: number): number {
    const at = this.next;
    this.next += Math.ceil((count + 1) / 8) * 8;
    return at;
  }

  place(bytes: ArrayLike<number>): number {
    const at = this.allocate(bytes.length);
    this.bytes(at, bytes.length).set(bytes);
    return at;
  }

  text(value: string): number {
    return this.place([...new TextEncoder().encode(value), 0]);
  }

  bytes(at: number, count: number): Uint8Array {
    return new Uint8Array(this.memory.buffer, at, count);
  }

  callback(fn: (...args: number[]) => number | void): number {
    return this.functions.push(fn) - 1;
  }
}
