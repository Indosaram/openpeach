import { afterAll, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DeviceClock, parseClock } from '../src/device-clock.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openpeach-clock-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const LIBRARY = `
#include <time.h>
long seen(void) { return time(NULL); }
`;
const PROGRAM = `
#include <dlfcn.h>
#include <pthread.h>
#include <stdio.h>
#include <sys/time.h>
#include <time.h>
int main(int count, char **given) {
  struct timespec real, before, after;
  struct timeval day;
  gettimeofday(&day, NULL);
  clock_gettime(CLOCK_REALTIME, &real);
  long (*seen)(void) = (long (*)(void))dlsym(dlopen(given[1], RTLD_NOW), "seen");
  printf("%ld %ld %ld %ld %llu ", (long)time(NULL), (long)day.tv_sec, (long)real.tv_sec, seen(), clock_gettime_nsec_np(CLOCK_REALTIME) / 1000000000);
  pthread_mutex_t mutex = PTHREAD_MUTEX_INITIALIZER;
  pthread_cond_t cond = PTHREAD_COND_INITIALIZER;
  pthread_mutex_lock(&mutex);
  real.tv_nsec += 50000000;
  if (real.tv_nsec >= 1000000000) { real.tv_nsec -= 1000000000; real.tv_sec++; }
  clock_gettime(CLOCK_MONOTONIC, &before);
  int ended = 0;
  while (!ended) ended = pthread_cond_timedwait(&cond, &mutex, &real);
  clock_gettime(CLOCK_MONOTONIC, &after);
  printf("%d\\n", after.tv_sec - before.tv_sec < 60);
}
`;

test.skipIf(process.platform !== 'darwin')('a process and the libraries it loads read the clock of the device', async () => {
  fs.writeFileSync(path.join(root, 'library.c'), LIBRARY);
  fs.writeFileSync(path.join(root, 'program.c'), PROGRAM);
  await Bun.$`cc -dynamiclib -o library.dylib library.c && cc -o program program.c`.cwd(root).quiet();
  const start = parseClock('2019-04-05T06:07:08Z');
  const clock = await DeviceClock.make(root, root, start);

  const expected = start.getTime() / 1000;
  const said = await Bun.$`./program ./library.dylib`.cwd(root).env({ ...process.env, ...clock.env }).text();
  const [ended, ...times] = said.trim().split(' ').map(Number).reverse();
  expect(times).toHaveLength(5);
  for (const time of times) expect(Math.abs(time - expected)).toBeLessThan(60);
  // A wait until a time on that clock ends then, not days later.
  expect(ended).toBe(1);
}, 60_000);

test('words that name no time are refused', () => {
  expect(() => parseClock('half past nine')).toThrow('"half past nine" is not a time');
});
