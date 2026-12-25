import { useEffect } from 'react';
import type { SoundEngine } from './engine';

// Taps only: pointerdown is not a gesture that every phone accepts for audio. Capture, so the
// unlock runs before a button's own handler can play a cue.
const UNLOCK_OPTIONS = { capture: true } as const;

export function useUnlockOnTap(engine: SoundEngine): void {
  useEffect(() => {
    const unlock = () => {
      engine.unlock();
    };
    document.addEventListener('click', unlock, UNLOCK_OPTIONS);
    document.addEventListener('touchend', unlock, UNLOCK_OPTIONS);
    return () => {
      document.removeEventListener('click', unlock, UNLOCK_OPTIONS);
      document.removeEventListener('touchend', unlock, UNLOCK_OPTIONS);
    };
  }, [engine]);
}
