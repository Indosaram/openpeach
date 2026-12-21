import { describe, expect, test } from 'bun:test';
import * as fc from 'fast-check';
import { createRebuildScheduler } from '../src/rebuild-scheduler.ts';

const NUM_RUNS = 150;

describe('createRebuildScheduler properties (fast-check)', () => {
  const reasonArb = fc.string({ minLength: 1, maxLength: 24 });

  test('burst schedules never overlap builds, coalesce to latest reason, and settle idle', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.array(reasonArb, { minLength: 1, maxLength: 8 }), {
          minLength: 1,
          maxLength: 6,
        }),
        async (waves) => {
          let inFlight = 0;
          let maxInFlight = 0;
          const builtReasons: string[] = [];

          const scheduler = createRebuildScheduler({
            build: async () => {
              inFlight += 1;
              if (inFlight > maxInFlight) maxInFlight = inFlight;
              await Promise.resolve();
              inFlight -= 1;
              return builtReasons.length + 1;
            },
            onBuilt: (_result, reason) => {
              builtReasons.push(reason);
            },
            onError: (err) => {
              throw err;
            },
          });

          for (const wave of waves) {
            const promises = wave.map((reason) => scheduler.request(reason));
            await Promise.all(promises);
            expect(scheduler.isBuilding()).toBe(false);

            const latestInWave = wave[wave.length - 1]!;
            expect(builtReasons[builtReasons.length - 1]).toBe(latestInWave);
          }

          expect(maxInFlight).toBeLessThanOrEqual(1);
          expect(scheduler.isBuilding()).toBe(false);
        }
      ),
      { numRuns: NUM_RUNS }
    );
  });

  test('interleaved failures never wedge the scheduler or overlap builds', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            reason: reasonArb,
            shouldFail: fc.boolean(),
          }),
          { minLength: 1, maxLength: 10 }
        ),
        async (requests) => {
          let inFlight = 0;
          let maxInFlight = 0;
          let buildCall = 0;
          const seen: string[] = [];

          const scheduler = createRebuildScheduler({
            build: async () => {
              inFlight += 1;
              if (inFlight > maxInFlight) maxInFlight = inFlight;
              const fail = requests[buildCall % requests.length]!.shouldFail;
              buildCall += 1;
              await Promise.resolve();
              inFlight -= 1;
              if (fail) throw new Error('simulated build error');
              return buildCall;
            },
            onBuilt: (_result, reason) => {
              seen.push(reason);
            },
            onError: (_err, reason) => {
              seen.push(reason);
            },
          });

          const promises = requests.map((r) => scheduler.request(r.reason));
          await Promise.all(promises);

          expect(maxInFlight).toBeLessThanOrEqual(1);
          expect(scheduler.isBuilding()).toBe(false);
          expect(seen.length).toBeGreaterThanOrEqual(1);
          expect(seen[0]).toBe(requests[0]!.reason);
          if (requests.length > 1) {
            expect(seen[seen.length - 1]).toBe(requests[requests.length - 1]!.reason);
            expect(seen.length).toBe(2);
          }
        }
      ),
      { numRuns: NUM_RUNS }
    );
  });
});
