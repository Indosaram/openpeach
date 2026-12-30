/** Returns a function that runs jobs one after another, in the order they were asked for. */
export function createSerialQueue(): <T>(job: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return (job) => {
    const run = tail.then(job);
    // The caller gets the failure; the queue only has to go on after it.
    tail = run.catch(() => undefined);
    return run;
  };
}
