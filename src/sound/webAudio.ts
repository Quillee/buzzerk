import type { AudioPort } from './audioPort';
import type { SoundCue } from './cues';

type ParamLike = {
  readonly setValueAtTime: (value: number, time: number) => unknown;
  readonly linearRampToValueAtTime: (value: number, time: number) => unknown;
  readonly exponentialRampToValueAtTime: (value: number, time: number) => unknown;
};

type NodeLike = { readonly connect: (target: never) => unknown };

type OscillatorLike = NodeLike & {
  type: string;
  readonly frequency: ParamLike;
  readonly start: (time: number) => void;
  readonly stop: (time: number) => void;
};

type GainLike = NodeLike & { readonly gain: ParamLike };

export type AudioContextLike = {
  readonly state: string;
  readonly currentTime: number;
  readonly destination: unknown;
  readonly resume: () => Promise<void>;
  readonly createOscillator: () => OscillatorLike;
  readonly createGain: () => GainLike;
};

type Note = {
  readonly frequency: number;
  readonly offset: number;
  readonly length: number;
  readonly wave: 'sine' | 'triangle' | 'square';
  readonly peak: number;
};

const note = (
  frequency: number,
  offset: number,
  length: number,
  wave: Note['wave'],
  peak: number,
): Note => ({ frequency, offset, length, wave, peak });

const TONES: Readonly<Record<SoundCue, readonly Note[]>> = Object.freeze({
  buzzerOpen: [note(440, 0, 0.1, 'triangle', 0.18), note(660, 0.09, 0.14, 'triangle', 0.18)],
  buzzWon: [note(196, 0, 0.22, 'square', 0.1), note(392, 0, 0.12, 'triangle', 0.16)],
  correct: [
    note(523, 0, 0.12, 'sine', 0.2),
    note(659, 0.1, 0.12, 'sine', 0.2),
    note(784, 0.2, 0.26, 'sine', 0.2),
  ],
  wrong: [note(220, 0, 0.16, 'square', 0.09), note(147, 0.14, 0.3, 'square', 0.09)],
  gameOver: [
    note(392, 0, 0.2, 'triangle', 0.18),
    note(330, 0.2, 0.2, 'triangle', 0.18),
    note(262, 0.4, 0.2, 'triangle', 0.18),
    note(196, 0.6, 0.5, 'triangle', 0.18),
  ],
});

const ATTACK_SECONDS = 0.01;
const SILENCE = 0.0001;
const STOP_MARGIN_SECONDS = 0.02;

export function cueSeconds(cue: SoundCue): number {
  return Math.max(...TONES[cue].map((tone) => tone.offset + tone.length));
}

function playNote(context: AudioContextLike, tone: Note, delay: number): void {
  const start = context.currentTime + delay + tone.offset;
  const end = start + tone.length;
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  oscillator.type = tone.wave;
  oscillator.frequency.setValueAtTime(tone.frequency, start);
  gain.gain.setValueAtTime(0, start);
  gain.gain.linearRampToValueAtTime(tone.peak, start + ATTACK_SECONDS);
  gain.gain.exponentialRampToValueAtTime(SILENCE, end);
  oscillator.connect(gain as never);
  gain.connect(context.destination as never);
  oscillator.start(start);
  oscillator.stop(end + STOP_MARGIN_SECONDS);
}

function resumeQuietly(context: AudioContextLike): void {
  try {
    context.resume().catch(() => undefined);
  } catch {
    // A context that cannot resume stays silent.
  }
}

export function createWebAudioPort(createContext: () => AudioContextLike | null): AudioPort {
  let context: AudioContextLike | null = null;
  return {
    unlock: () => {
      try {
        context ??= createContext();
      } catch {
        return false;
      }
      if (context === null) return false;
      if (context.state !== 'running') resumeQuietly(context);
      return true;
    },
    resume: () => {
      if (context !== null && context.state !== 'running') resumeQuietly(context);
    },
    isRunning: () => context?.state === 'running',
    play: (cue, delay = 0) => {
      if (context === null) return;
      if (context.state !== 'running') {
        resumeQuietly(context);
        return;
      }
      try {
        for (const tone of TONES[cue]) playNote(context, tone, delay);
      } catch {
        // A tone that cannot be built is skipped.
      }
    },
  };
}

type AudioWindow = {
  readonly AudioContext?: new () => AudioContextLike;
  readonly webkitAudioContext?: new () => AudioContextLike;
};

export function createBrowserAudioContext(host: AudioWindow = globalThis): AudioContextLike | null {
  const Constructor = host.AudioContext ?? host.webkitAudioContext;
  return Constructor === undefined ? null : new Constructor();
}
