import { useEffect } from 'react';
import type { SoundEngine } from './engine';

// Taps only: pointerdown is not a gesture that every phone accepts for audio.
export function useUnlockOnTap(engine: SoundEngine): void {
  useEffect(() => {
    const unlock = () => {
      engine.unlock();
    };
    document.addEventListener('click', unlock);
    document.addEventListener('touchend', unlock);
    return () => {
      document.removeEventListener('click', unlock);
      document.removeEventListener('touchend', unlock);
    };
  }, [engine]);
}
