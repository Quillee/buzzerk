import type { AudioPort } from './audioPort';
import type { SoundCue } from './cues';

export type AudioLogEntry =
  | { readonly kind: 'unlock' }
  | { readonly kind: 'resume' }
  | { readonly kind: 'play'; readonly cue: SoundCue; readonly delay: number };

export type RecordingAudio = AudioPort & {
  readonly log: readonly AudioLogEntry[];
  readonly played: readonly { readonly cue: SoundCue; readonly delay: number }[];
  readonly unlockCalls: number;
  readonly resumeCalls: number;
  readonly setFailing: (failing: boolean) => void;
  readonly setRunning: (running: boolean) => void;
};

type RecordingOptions = {
  readonly supported?: boolean;
  readonly failing?: boolean;
  readonly running?: boolean;
  readonly failingCues?: readonly SoundCue[];
};

export function createRecordingAudio(options: RecordingOptions = {}): RecordingAudio {
  const log: AudioLogEntry[] = [];
  const played: { readonly cue: SoundCue; readonly delay: number }[] = [];
  let failing = options.failing ?? false;
  let unlockCalls = 0;
  let resumeCalls = 0;
  let running = options.running ?? true;
  return {
    log,
    played,
    get unlockCalls() {
      return unlockCalls;
    },
    get resumeCalls() {
      return resumeCalls;
    },
    setFailing: (value) => {
      failing = value;
    },
    setRunning: (value) => {
      running = value;
    },
    isRunning: () => running,
    resume: () => {
      if (failing) throw new Error('audio failed');
      resumeCalls += 1;
      log.push({ kind: 'resume' });
    },
    unlock: () => {
      if (failing) throw new Error('audio failed');
      unlockCalls += 1;
      log.push({ kind: 'unlock' });
      return options.supported ?? true;
    },
    play: (cue, delay = 0) => {
      if (failing || options.failingCues?.includes(cue) === true) throw new Error('audio failed');
      log.push({ kind: 'play', cue, delay });
      played.push({ cue, delay });
    },
  };
}
