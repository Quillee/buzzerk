import type { AudioPort } from './audioPort';
import type { SoundCue } from './cues';

export type AudioLogEntry =
  { readonly kind: 'unlock' } | { readonly kind: 'play'; readonly cue: SoundCue };

export type RecordingAudio = AudioPort & {
  readonly log: readonly AudioLogEntry[];
  readonly played: readonly { readonly cue: SoundCue }[];
  readonly unlockCalls: number;
  readonly setFailing: (failing: boolean) => void;
};

type RecordingOptions = {
  readonly supported?: boolean;
  readonly failing?: boolean;
  readonly failingCues?: readonly SoundCue[];
};

export function createRecordingAudio(options: RecordingOptions = {}): RecordingAudio {
  const log: AudioLogEntry[] = [];
  const played: { readonly cue: SoundCue }[] = [];
  let failing = options.failing ?? false;
  let unlockCalls = 0;
  return {
    log,
    played,
    get unlockCalls() {
      return unlockCalls;
    },
    setFailing: (value) => {
      failing = value;
    },
    unlock: () => {
      if (failing) throw new Error('audio failed');
      unlockCalls += 1;
      log.push({ kind: 'unlock' });
      return options.supported ?? true;
    },
    play: (cue) => {
      if (failing || options.failingCues?.includes(cue) === true) throw new Error('audio failed');
      log.push({ kind: 'play', cue });
      played.push({ cue });
    },
  };
}
