import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createMemoryStore } from '../recovery/fakePorts';
import { createSoundEngine } from './engine';
import { createRecordingAudio } from './fakeAudio';
import { createMuteStore } from './muteStore';
import { useUnlockOnTap } from './useUnlockOnTap';

describe('useUnlockOnTap', () => {
  it('unlocks before a button own click handler runs', async () => {
    const audio = createRecordingAudio();
    const engine = createSoundEngine({
      audio,
      mute: createMuteStore(createMemoryStore()),
      foreground: null,
    });
    let unlocksSeenByHandler = -1;
    function Probe() {
      useUnlockOnTap(engine);
      return (
        <button
          type="button"
          onClick={() => {
            unlocksSeenByHandler = audio.unlockCalls;
          }}
        >
          Correct
        </button>
      );
    }
    const view = render(<Probe />);

    await userEvent.click(screen.getByRole('button', { name: 'Correct' }));

    expect(unlocksSeenByHandler).toBe(1);
    view.unmount();
  });
});
