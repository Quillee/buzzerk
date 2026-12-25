import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { createMemoryStore } from '../recovery/fakePorts';
import { createMuteStore } from '../sound/muteStore';
import { BuzzerScreen } from './BuzzerScreen';
import { GameOverScreen } from './GameOverScreen';
import { HostGame } from './HostGame';
import {
  createFakeHostStore,
  createFakePlayerStore,
  idleRoom,
  player,
  ROOM_CODE,
} from './fakeStores';
import { ReconnectingScreen } from './ReconnectingScreen';

const alice = player('a', 'Alice');
const bob = player('b', 'Bob');
const mute = () => createMuteStore(createMemoryStore());
const soundChip = () => screen.getByRole('button', { name: /Sound (on|off)/ });

describe('mute chip placement', () => {
  it('is on the player buzzer screen', () => {
    const store = createFakePlayerStore({
      status: 'connected',
      playerId: alice.id,
      room: idleRoom([alice, bob]),
    });

    render(<BuzzerScreen store={store} mute={mute()} />);

    expect(soundChip()).toBeVisible();
  });

  it('is on the buzzer screen kept under a reconnecting notice', () => {
    const store = createFakePlayerStore({
      status: 'reconnecting',
      playerId: alice.id,
      room: idleRoom([alice, bob]),
    });

    render(<BuzzerScreen store={store} offline mute={mute()} />);

    expect(soundChip()).toBeVisible();
  });

  it('is on the reconnecting screen when there is no room yet', () => {
    render(
      <ReconnectingScreen
        reason={null}
        graceEndsAt={null}
        now={() => 0}
        onRetry={() => undefined}
        onLeave={() => undefined}
        mute={mute()}
      />,
    );

    expect(soundChip()).toBeVisible();
  });

  it('is on the game over screen', () => {
    render(
      <GameOverScreen
        standings={[
          { playerId: alice.id, name: 'Alice', score: 3 },
          { playerId: bob.id, name: 'Bob', score: 1 },
        ]}
        playerId={alice.id}
        mute={mute()}
      />,
    );

    expect(soundChip()).toBeVisible();
  });

  it('is on the host game screen', () => {
    const store = createFakeHostStore({ room: idleRoom([alice, bob]) });

    render(
      <HostGame store={store} joinUrl={`example.test/join?code=${ROOM_CODE}`} mute={mute()} />,
    );

    expect(soundChip()).toBeVisible();
  });
});
