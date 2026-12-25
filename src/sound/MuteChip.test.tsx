import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { err } from '../domain/result';
import { createMemoryStore } from '../recovery/fakePorts';
import type { KeyValueStore } from '../recovery/ports';
import { MuteChip } from './MuteChip';
import { createMuteStore, MUTE_STORAGE_KEY } from './muteStore';

function renderChip(storage: KeyValueStore) {
  const mute = createMuteStore(storage);
  render(<MuteChip mute={mute} />);
  return mute;
}

const soundChip = () => screen.getByRole('button', { name: /Sound (on|off)/ });

describe('MuteChip', () => {
  it('starts as Sound on when nothing is saved', () => {
    renderChip(createMemoryStore());

    expect(soundChip()).toHaveAccessibleName('Sound on');
    expect(soundChip()).not.toHaveAttribute('aria-pressed');
  });

  it('toggles between Sound on and Sound off and saves each choice', async () => {
    const storage = createMemoryStore();
    const mute = renderChip(storage);
    const user = userEvent.setup();

    await user.click(soundChip());

    expect(soundChip()).toHaveAccessibleName('Sound off');
    expect(mute.getState().muted).toBe(true);
    expect(storage.raw.get(MUTE_STORAGE_KEY)).toBe('true');

    await user.click(soundChip());

    expect(soundChip()).toHaveTextContent('Sound on');
    expect(storage.raw.get(MUTE_STORAGE_KEY)).toBe('false');
  });

  it('shows the remembered mute state after a reload', () => {
    const storage = createMemoryStore();
    storage.raw.set(MUTE_STORAGE_KEY, 'true');
    renderChip(storage);

    expect(soundChip()).toHaveAccessibleName('Sound off');
  });

  it('still toggles for the page when storage is unavailable', async () => {
    const broken: KeyValueStore = {
      get: () => err('storageUnavailable'),
      set: () => err('storageUnavailable'),
      remove: () => err('storageUnavailable'),
    };
    renderChip(broken);
    const user = userEvent.setup();

    await user.click(soundChip());

    expect(soundChip()).toHaveTextContent('Sound off');
  });
});
