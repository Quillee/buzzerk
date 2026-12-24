import { useStore } from 'zustand';
import { systemClock, type Clock } from '../session/clock';
import type { PlayerReason, PlayerStore } from '../session/playerStore';
import { BuzzerScreen } from './BuzzerScreen';
import { GameOverScreen } from './GameOverScreen';
import { HostGoneScreen } from './HostGoneScreen';
import { JoinScreen } from './JoinScreen';
import { ReconnectingNotice, ReconnectingScreen } from './ReconnectingScreen';
import { RoomClosedScreen } from './RoomClosedScreen';
import { SeatLostScreen } from './SeatLostScreen';

type PlayerScreenProps = {
  readonly store: PlayerStore;
  readonly initialCode?: string | undefined;
  // The clock the reconnecting countdown reads; the one the store sets its deadline by.
  readonly now?: Clock | undefined;
};

const RECONNECT_REASONS = ['reconnecting', 'hostAway', 'noConnection', 'hostUnreachable'] as const;
const CLOSED_REASONS = [
  'hostClosed',
  'hostDidNotReturn',
  'roomNotFound',
  'brokerUnreachable',
  'hostUnreachable',
] as const;
const SEAT_LOST_REASONS = ['seatGone', 'replaced', 'proofFailed', 'insecurePage'] as const;

function reasonIn<T extends PlayerReason>(
  reason: PlayerReason | null,
  options: readonly T[],
): T | null {
  return options.find((option) => option === reason) ?? null;
}

export function PlayerScreen({ store, initialCode, now: clock }: PlayerScreenProps) {
  const now = clock ?? systemClock;
  const status = useStore(store, (state) => state.status);
  const reason = useStore(store, (state) => state.reason);
  const graceEndsAt = useStore(store, (state) => state.graceEndsAt);
  const close = useStore(store, (state) => state.close);
  const leave = useStore(store, (state) => state.leave);
  const retry = useStore(store, (state) => state.retry);
  const room = useStore(store, (state) => state.room);
  const playerId = useStore(store, (state) => state.playerId);
  const finalStandings = room?.phase === 'over' ? room.standings : null;
  switch (status) {
    case 'idle':
    case 'connecting':
    case 'failed':
      return <JoinScreen store={store} initialCode={initialCode} />;
    case 'connected':
      return finalStandings === null ? (
        <BuzzerScreen store={store} />
      ) : (
        <GameOverScreen standings={finalStandings} playerId={playerId} />
      );
    case 'hostGone':
      return <HostGoneScreen finalStandings={finalStandings} playerId={playerId} onLeave={close} />;
    case 'reconnecting': {
      const notice = {
        reason: reasonIn(reason, RECONNECT_REASONS),
        graceEndsAt,
        now,
        onRetry: retry,
        onLeave: leave,
      };
      if (room === null) return <ReconnectingScreen {...notice} />;
      return (
        <>
          <ReconnectingNotice {...notice} />
          {finalStandings === null ? (
            <BuzzerScreen store={store} offline />
          ) : (
            <GameOverScreen standings={finalStandings} playerId={playerId} />
          )}
        </>
      );
    }
    case 'seatLost':
      return <SeatLostScreen reason={reasonIn(reason, SEAT_LOST_REASONS)} onLeave={leave} />;
    case 'roomClosed':
      return (
        <RoomClosedScreen
          reason={reasonIn(reason, CLOSED_REASONS)}
          finalStandings={finalStandings}
          playerId={playerId}
          onRetry={retry}
          onLeave={leave}
        />
      );
    default: {
      const unreachable: never = status;
      return unreachable;
    }
  }
}
