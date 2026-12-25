import type { SoundCue } from './cues';

// unlock() runs inside a user gesture; it returns whether sound can work on this device.
// resume() may run outside a gesture and can be refused; a later unlock() tries again.
export type AudioPort = {
  readonly unlock: () => boolean;
  readonly resume: () => void;
  readonly isRunning: () => boolean;
  readonly play: (cue: SoundCue, delaySeconds?: number) => void;
};
