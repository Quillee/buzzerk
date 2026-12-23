import { describe, expect, it } from 'vitest';
import {
  boundBuzzTime,
  computeOffset,
  contradictsOffset,
  correctTimestamp,
  isValidSample,
  largestRoundTrip,
  MAX_TRUSTED_ROUND_TRIP_MS,
  trustedRoundTrip,
  type SyncSample,
} from './clockSync';

const sample = (sentAt: number, clientAt: number, receivedAt: number): SyncSample => ({
  sentAt,
  clientAt,
  receivedAt,
});

const sampleWith = (offset: number, roundTripMs: number): SyncSample =>
  sample(0, roundTripMs / 2 - offset, roundTripMs);

describe('computeOffset', () => {
  it('returns null when there are no samples', () => {
    expect(computeOffset([])).toBeNull();
  });

  it('is positive when the host clock is ahead of the player clock', () => {
    const samples = [sample(1000, 900, 1020), sample(2000, 1900, 2020)];
    expect(computeOffset(samples)).toBe(110);
  });

  it('is negative when the host clock is behind the player clock', () => {
    const samples = [sample(1000, 1100, 1020), sample(2000, 2100, 2020)];
    expect(computeOffset(samples)).toBe(-90);
  });

  it.each([
    { position: 'first', roundTrips: [20, 100, 40] },
    { position: 'middle', roundTrips: [100, 20, 40] },
    { position: 'last', roundTrips: [100, 40, 20] },
  ])('takes the sample with the shortest round trip when it is $position', ({ roundTrips }) => {
    expect(computeOffset(roundTrips.map((ms) => sampleWith(ms * 3, ms)))).toBe(60);
  });

  it('compares round trips as numbers, not as text', () => {
    expect(computeOffset([sampleWith(1, 100), sampleWith(2, 9), sampleWith(3, 10)])).toBe(2);
  });

  it('takes the newest sample on a tie', () => {
    const samples = [sampleWith(1, 20), sampleWith(2, 20), sampleWith(3, 90)];
    expect(computeOffset(samples)).toBe(2);
  });

  it('is not moved by one wild outlier with a longer round trip', () => {
    const steady = [-100, -101, -99, -100, -102, -98].map((offset) => sampleWith(offset, 20));
    expect(computeOffset([...steady, sampleWith(-100_000, 22)])).toBe(computeOffset(steady));
  });

  it('uses a sample over 2000 ms only when there is nothing better', () => {
    const slow = sampleWith(7, 2_001);
    expect(computeOffset([slow, sampleWith(3, 2_000)])).toBe(3);
    expect(computeOffset([slow])).toBe(7);
  });

  it.each([
    { name: 'a negative round trip', invalid: sample(100, 0, 60) },
    { name: 'a NaN round trip', invalid: sample(NaN, 0, 60) },
    { name: 'an infinite receive time', invalid: sample(0, 0, Infinity) },
    { name: 'an infinite client time', invalid: sample(0, -Infinity, 0) },
    { name: 'a NaN client time', invalid: sample(0, NaN, 0) },
  ])('never chooses $name', ({ invalid }) => {
    const valid = sampleWith(5, 80);
    expect(isValidSample(invalid)).toBe(false);
    expect(computeOffset([invalid, valid])).toBe(5);
    expect(computeOffset([valid, invalid])).toBe(5);
    expect(computeOffset([invalid])).toBeNull();
  });

  it('does not mutate the input array or its samples', () => {
    const samples = [30, 10, 20].map((ms) => sampleWith(ms, ms));
    const snapshot = structuredClone(samples);
    computeOffset(samples);
    expect(samples).toEqual(snapshot);
  });

  it('recovers the true host time under a symmetric delay', () => {
    const trueSkew = 250;
    const oneWayDelay = 40;
    const samples = [0, 1, 2, 3, 4, 5, 6].map((index) => {
      const hostSentAt = 10000 + index * 500;
      const clientAt = hostSentAt + oneWayDelay - trueSkew;
      return sample(hostSentAt, clientAt, hostSentAt + 2 * oneWayDelay);
    });
    const offset = computeOffset(samples);
    if (offset === null) throw new Error('expected an offset');
    const playerNow = 12345 - trueSkew;
    expect(correctTimestamp(playerNow, offset)).toBe(12345);
  });
});

describe('correctTimestamp', () => {
  it('adds the offset to a client timestamp', () => {
    expect(correctTimestamp(1000, 75)).toBe(1075);
    expect(correctTimestamp(1000, -75)).toBe(925);
  });
});

describe('largestRoundTrip', () => {
  it('returns the longest span from send to receive', () => {
    expect(largestRoundTrip([sample(0, 0, 40), sample(100, 0, 190), sample(300, 0, 320)])).toBe(90);
  });

  it('returns 0 when there are no samples', () => {
    expect(largestRoundTrip([])).toBe(0);
  });
});

describe('boundBuzzTime', () => {
  it('keeps a time inside the allowed window', () => {
    expect(boundBuzzTime(1800, 2000, 100, 100)).toBe(1800);
  });

  it('raises a time earlier than the link could explain', () => {
    expect(boundBuzzTime(1000, 2000, 100, 100)).toBe(1800);
  });

  it('lowers a time later than the receive time to the receive time', () => {
    expect(boundBuzzTime(2500, 2000, 100, 100)).toBe(2000);
  });

  it('clamps an infinite time to the window edges', () => {
    expect(boundBuzzTime(Infinity, 2000, 100, 100)).toBe(2000);
    expect(boundBuzzTime(-Infinity, 2000, 100, 100)).toBe(1800);
  });
});

describe('trustedRoundTrip', () => {
  it('uses the measured round trip up to 300 ms and never more', () => {
    expect(MAX_TRUSTED_ROUND_TRIP_MS).toBe(300);
    expect(trustedRoundTrip([sample(0, 0, 240)])).toBe(240);
    expect(trustedRoundTrip([sample(0, 0, 40), sample(0, 0, 4_000)])).toBe(300);
  });
});

describe('contradictsOffset', () => {
  it('allows half the round trip plus 50 ms of disagreement', () => {
    expect(contradictsOffset(sample(0, -100, 100), 0)).toBe(true);
    expect(contradictsOffset(sample(0, -50, 100), 0)).toBe(false);
    expect(contradictsOffset(sample(0, -51, 100), 0)).toBe(true);
    expect(contradictsOffset(sample(0, 151, 100), 0)).toBe(true);
    expect(contradictsOffset(sample(0, 150, 100), 0)).toBe(false);
  });

  it('never trusts a sample too slow to use', () => {
    expect(contradictsOffset(sample(0, -9_000, 2_001), 0)).toBe(false);
  });

  it('is not triggered by any one-sided delay on an otherwise steady link', () => {
    for (const up of [0, 50, 400, 1_500]) {
      expect(contradictsOffset(sample(0, 20, 20 + up), 0)).toBe(false);
    }
  });
});
