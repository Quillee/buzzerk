export const SYNC_SAMPLE_COUNT = 7;
export const MAX_TRUSTED_ROUND_TRIP_MS = 300;
export const MAX_USABLE_ROUND_TRIP_MS = 2_000;
export const OFFSET_TOLERANCE_MS = 50;

export type SyncSample = {
  readonly sentAt: number;
  readonly clientAt: number;
  readonly receivedAt: number;
};

const sampleOffset = (sample: SyncSample): number =>
  (sample.sentAt + sample.receivedAt) / 2 - sample.clientAt;

const roundTrip = (sample: SyncSample): number => sample.receivedAt - sample.sentAt;

const isUsable = (sample: SyncSample): boolean => roundTrip(sample) <= MAX_USABLE_ROUND_TRIP_MS;

// A negative round trip means the host clock stepped back during the ping.
export const isValidSample = (sample: SyncSample): boolean =>
  roundTrip(sample) >= 0 &&
  Number.isFinite(roundTrip(sample)) &&
  Number.isFinite(sampleOffset(sample));

// Delay alone can shift a sample by at most half its round trip; a larger shift means a clock moved.
export function contradictsOffset(sample: SyncSample, offset: number): boolean {
  if (!isUsable(sample)) return false;
  const explainedByDelay = roundTrip(sample) / 2 + OFFSET_TOLERANCE_MS;
  return Math.abs(sampleOffset(sample) - offset) > explainedByDelay;
}

// Delay can shift an offset by up to half the round trip, so the shortest one is the most exact.
export function computeOffset(samples: readonly SyncSample[]): number | null {
  let best: SyncSample | null = null;
  for (const sample of samples) {
    if (!isValidSample(sample)) continue;
    if (best === null || roundTrip(sample) <= roundTrip(best)) best = sample;
  }
  return best === null ? null : sampleOffset(best);
}

export function correctTimestamp(clientAt: number, offset: number): number {
  return clientAt + offset;
}

export function largestRoundTrip(samples: readonly SyncSample[]): number {
  return samples.reduce((largest, sample) => Math.max(largest, roundTrip(sample)), 0);
}

// A client can inflate its round trip by holding pongs, so only part of it is believed.
export function trustedRoundTrip(samples: readonly SyncSample[]): number {
  return Math.min(largestRoundTrip(samples), MAX_TRUSTED_ROUND_TRIP_MS);
}

export function boundBuzzTime(
  correctedAt: number,
  receivedAt: number,
  roundTripMs: number,
  marginMs: number,
): number {
  const earliest = receivedAt - (roundTripMs + marginMs);
  return Math.min(Math.max(correctedAt, earliest), receivedAt);
}
