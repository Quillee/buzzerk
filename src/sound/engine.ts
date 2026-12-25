import type { AudioPort } from './audioPort';
import type { SoundCue } from './cues';
import type { MuteStore } from './muteStore';
import { cueSeconds } from './webAudio';

export type SoundEngine = {
  // Call from a tap or key press, every time: it also resumes a suspended context.
  readonly unlock: () => void;
  readonly play: (cues: readonly SoundCue[]) => void;
  readonly isUnlocked: () => boolean;
  readonly dispose: () => void;
};

type EventSourceLike = {
  readonly addEventListener: (type: string, listener: () => void) => void;
  readonly removeEventListener: (type: string, listener: () => void) => void;
};

export type ForegroundSource = {
  readonly document: EventSourceLike & { readonly visibilityState: string };
  readonly window: EventSourceLike;
};

type EngineOptions = {
  readonly audio: AudioPort;
  readonly mute: MuteStore;
  readonly foreground?: ForegroundSource | null;
};

const CUE_GAP_SECONDS = 0.05;

const browserForeground = (): ForegroundSource | null =>
  typeof document === 'undefined' || typeof window === 'undefined' ? null : { document, window };

export function createSoundEngine({
  audio,
  mute,
  foreground = browserForeground(),
}: EngineOptions): SoundEngine {
  let unlocked = false;

  const resumeInForeground = () => {
    if (!unlocked) return;
    try {
      audio.resume();
    } catch {
      // A refused resume leaves the next gesture to unlock again.
    }
  };
  const onVisibility = () => {
    if (foreground?.document.visibilityState === 'visible') resumeInForeground();
  };
  foreground?.document.addEventListener('visibilitychange', onVisibility);
  foreground?.window.addEventListener('pageshow', resumeInForeground);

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
      let delay = 0;
      for (const cue of cues) {
        try {
          audio.play(cue, delay);
        } catch {
          // Skip this cue and keep going.
        }
        delay += cueSeconds(cue) + CUE_GAP_SECONDS;
      }
    },
    isUnlocked: () => {
      try {
        return unlocked && audio.isRunning();
      } catch {
        return false;
      }
    },
    dispose: () => {
      foreground?.document.removeEventListener('visibilitychange', onVisibility);
      foreground?.window.removeEventListener('pageshow', resumeInForeground);
    },
  };
}
