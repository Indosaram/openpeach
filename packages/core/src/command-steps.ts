/**
 * Work that runs commands, written once as a generator and run by a synchronous or an
 * asynchronous build.
 */

export interface Command {
  args: string[];
  cwd: string;
  env: Record<string, string | undefined>;
}

export interface CommandOutput {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export type Steps<T> = Generator<Command, T, CommandOutput>;

export function runStepsSync<T>(steps: Steps<T>): T {
  let step = steps.next();
  while (!step.done) {
    const { args, cwd, env } = step.value;
    const { exitCode, stdout, stderr } = Bun.spawnSync(args, { cwd, env, stdout: 'pipe', stderr: 'pipe' });
    step = steps.next({ exitCode, stdout: stdout.toString(), stderr: stderr.toString() });
  }
  return step.value;
}

export async function runStepsAsync<T>(steps: Steps<T>): Promise<T> {
  let step = steps.next();
  while (!step.done) {
    const { args, cwd, env } = step.value;
    const child = Bun.spawn(args, { cwd, env, stdout: 'pipe', stderr: 'pipe' });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    step = steps.next({ exitCode, stdout, stderr });
  }
  return step.value;
}
