import type { SoundCue } from './cues';

// unlock() runs inside a user gesture; it returns whether sound can work on this device.
export type AudioPort = {
  readonly unlock: () => boolean;
  readonly play: (cue: SoundCue) => void;
};
