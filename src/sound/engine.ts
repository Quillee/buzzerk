import type { AudioPort } from './audioPort';
import type { SoundCue } from './cues';
import type { MuteStore } from './muteStore';

export type SoundEngine = {
  // Call from a tap or key press, every time: it also resumes a suspended context.
  readonly unlock: () => void;
  readonly play: (cues: readonly SoundCue[]) => void;
  readonly isUnlocked: () => boolean;
};

type EngineOptions = { readonly audio: AudioPort; readonly mute: MuteStore };

export function createSoundEngine({ audio, mute }: EngineOptions): SoundEngine {
  let unlocked = false;
  return {
    unlock: () => {
      try {
        if (audio.unlock()) unlocked = true;
      } catch {
        // Sound is a convenience; a broken audio stack must never break a press.
      }
    },
    play: (cues) => {
      if (!unlocked || mute.getState().muted) return;
      for (const cue of cues) {
        try {
          audio.play(cue);
        } catch {
          // Skip this cue and keep going.
        }
      }
    },
    isUnlocked: () => unlocked,
  };
}
