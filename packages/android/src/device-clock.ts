import fs from 'node:fs';
import path from 'node:path';
import { resolveAndroidHostDir } from './gradle-build.ts';
import { runCommandAsync } from './jvm-worker.ts';

const COMPILE_TIMEOUT_MS = 60_000;
const JAVA_TIMEOUT_MS = 10_000;

const NANOS_PER_MS = 1_000_000n;

/** A time as a phone's inventory or a person writes it, such as 2026-01-31T09:30:00Z. */
export function parseClock(words: string): Date {
  const at = new Date(words);
  if (Number.isNaN(at.getTime())) throw new Error(`"${words}" is not a time. Write one like 2026-01-31T09:30:00Z`);
  return at;
}

/** The JDK's own program. macOS's /usr/bin/java only starts that one, and the system lets no library into it. */
export async function jdkJava(javaBin: string): Promise<string> {
  const said = await runCommandAsync(javaBin, ['-XshowSettings:properties', '-version'], JAVA_TIMEOUT_MS);
  const home = said.stderr.match(/^\s*java\.home = (.+)$/m)?.[1];
  if (!home) throw new Error(`${javaBin} doesn't say where its JDK is`);
  return path.join(home.trim(), 'bin', 'java');
}

/** Lets an app's process, its native libraries included, read another time than this computer's. */
export class DeviceClock {
  /** The nanoseconds the clock is ahead, as one little-endian int64 that may change while the process runs. */
  readonly file: string;
  readonly env: Record<string, string>;

  private constructor(library: string, file: string) {
    this.file = file;
    this.env = { DYLD_INSERT_LIBRARIES: library, OPENPEACH_CLOCK: file };
  }

  /** @param start what the clock says now. It runs on from there. */
  static async make(cacheDir: string, runDir: string, start: Date): Promise<DeviceClock> {
    if (process.platform !== 'darwin') throw new Error('An Android app can have another clock than this computer only on macOS');
    const source = path.join(resolveAndroidHostDir(), 'native', 'device_clock.c');
    const library = path.join(cacheDir, `libdevice_clock-${Bun.hash(fs.readFileSync(source)).toString(16)}.dylib`);
    if (!fs.existsSync(library)) {
      const made = `${library}.${process.pid}-${path.basename(runDir)}`;
      // Java may be built for the other architecture.
      const done = await runCommandAsync('cc', ['-dynamiclib', '-O2', '-arch', 'arm64', '-arch', 'x86_64', '-o', made, source], COMPILE_TIMEOUT_MS);
      if (done.exitCode !== 0) throw new Error(`The device clock didn't compile: ${done.stderr.trim()}`);
      fs.renameSync(made, library);
    }
    const file = path.join(runDir, 'clock');
    const ahead = Buffer.alloc(8);
    ahead.writeBigInt64LE(BigInt(start.getTime() - Date.now()) * NANOS_PER_MS);
    fs.writeFileSync(file, ahead);
    return new DeviceClock(library, file);
  }
}
