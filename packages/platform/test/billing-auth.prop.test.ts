import { describe, expect, test } from 'bun:test';
import * as fc from 'fast-check';
import {
  signCreemPayloadForTest,
  signStripePayloadForTest,
  verifyCreemSignature,
  verifyStripeSignature,
} from '../src/billing-auth.ts';

const NUM_RUNS = 200;

describe('verifyStripeSignature properties (fast-check)', () => {
  const timestampArb = fc.integer({ min: 1_000_000, max: 2_000_000_000 });
  const secretArb = fc.string({ minLength: 1, maxLength: 128 });
  const bodyArb = fc.string({ minLength: 0, maxLength: 512 });

  test('round-trips for arbitrary UTF-8 bodies and secrets within <= 300s replay window', () => {
    fc.assert(
      fc.property(
        bodyArb,
        secretArb,
        timestampArb,
        fc.integer({ min: -300, max: 300 }),
        (rawBody, secret, nowSec, deltaSec) => {
          const ts = nowSec + deltaSec;
          const header = signStripePayloadForTest(rawBody, secret, ts);
          expect(verifyStripeSignature(rawBody, header, secret, nowSec)).toBe(true);
        }
      ),
      { numRuns: NUM_RUNS }
    );
  });

  test('rejects signatures outside the 300s replay window', () => {
    fc.assert(
      fc.property(
        bodyArb,
        secretArb,
        timestampArb,
        fc.integer({ min: 301, max: 100_000 }),
        fc.constantFrom(-1, 1),
        (rawBody, secret, nowSec, absDelta, sign) => {
          const ts = nowSec + sign * absDelta;
          const header = signStripePayloadForTest(rawBody, secret, ts);
          expect(verifyStripeSignature(rawBody, header, secret, nowSec)).toBe(false);
        }
      ),
      { numRuns: NUM_RUNS }
    );
  });

  test('rejects tampered bodies', () => {
    fc.assert(
      fc.property(
        bodyArb,
        bodyArb,
        secretArb,
        timestampArb,
        (rawBody, otherBody, secret, nowSec) => {
          fc.pre(rawBody !== otherBody);
          const header = signStripePayloadForTest(rawBody, secret, nowSec);
          expect(verifyStripeSignature(otherBody, header, secret, nowSec)).toBe(false);
        }
      ),
      { numRuns: NUM_RUNS }
    );
  });

  test('rejects mismatched secrets', () => {
    fc.assert(
      fc.property(
        bodyArb,
        secretArb,
        secretArb,
        timestampArb,
        (rawBody, secret, wrongSecret, nowSec) => {
          fc.pre(secret !== wrongSecret);
          const header = signStripePayloadForTest(rawBody, secret, nowSec);
          expect(verifyStripeSignature(rawBody, header, wrongSecret, nowSec)).toBe(false);
        }
      ),
      { numRuns: NUM_RUNS }
    );
  });

  test('rejects malformed headers and empty secrets', () => {
    const malformedHeaderArb = fc.oneof(
      fc.constant(null),
      fc.constant(''),
      fc.constant('t=notanumber,v1=' + 'a'.repeat(64)),
      fc.constant('t=1700000000'),
      fc.constant('v1=' + 'a'.repeat(64)),
      fc.constant('t=1700000000,v1=short'),
      fc.constant('t=1700000000,v1=' + 'z'.repeat(64)),
      fc.string({ maxLength: 100 }).filter((s) => !s.includes('v1='))
    );

    fc.assert(
      fc.property(
        bodyArb,
        malformedHeaderArb,
        secretArb,
        timestampArb,
        (rawBody, header, secret, nowSec) => {
          expect(verifyStripeSignature(rawBody, header, secret, nowSec)).toBe(false);
          expect(verifyStripeSignature(rawBody, signStripePayloadForTest(rawBody, secret, nowSec), '', nowSec)).toBe(false);
        }
      ),
      { numRuns: NUM_RUNS }
    );
  });
});

describe('verifyCreemSignature properties (fast-check)', () => {
  const secretArb = fc.string({ minLength: 1, maxLength: 128 });
  const bodyArb = fc.string({ minLength: 0, maxLength: 512 });

  test('round-trips for arbitrary UTF-8 bodies and secrets', () => {
    fc.assert(
      fc.property(bodyArb, secretArb, (rawBody, secret) => {
        const sig = signCreemPayloadForTest(rawBody, secret);
        expect(verifyCreemSignature(rawBody, sig, secret)).toBe(true);
      }),
      { numRuns: NUM_RUNS }
    );
  });

  test('rejects tampered bodies and mismatched secrets', () => {
    fc.assert(
      fc.property(bodyArb, bodyArb, secretArb, secretArb, (rawBody, otherBody, secret, wrongSecret) => {
        const sig = signCreemPayloadForTest(rawBody, secret);
        if (rawBody !== otherBody) {
          expect(verifyCreemSignature(otherBody, sig, secret)).toBe(false);
        }
        if (secret !== wrongSecret) {
          expect(verifyCreemSignature(rawBody, sig, wrongSecret)).toBe(false);
        }
      }),
      { numRuns: NUM_RUNS }
    );
  });

  test('rejects malformed headers and empty secrets', () => {
    const malformedArb = fc.oneof(
      fc.constant(null),
      fc.constant(''),
      fc.constant('short'),
      fc.constant('z'.repeat(64))
    );
    fc.assert(
      fc.property(bodyArb, malformedArb, secretArb, (rawBody, badSig, secret) => {
        expect(verifyCreemSignature(rawBody, badSig, secret)).toBe(false);
        expect(verifyCreemSignature(rawBody, signCreemPayloadForTest(rawBody, secret), '')).toBe(false);
      }),
      { numRuns: NUM_RUNS }
    );
  });
});
