import { useStore } from 'zustand';
import type { PlayerStore } from '../session/playerStore';
import { BuzzerScreen } from './BuzzerScreen';
import { GameOverScreen } from './GameOverScreen';
import { HostGoneScreen } from './HostGoneScreen';
import { JoinScreen } from './JoinScreen';

type PlayerScreenProps = {
  readonly store: PlayerStore;
  readonly initialCode?: string | undefined;
};

export function PlayerScreen({ store, initialCode }: PlayerScreenProps) {
  const status = useStore(store, (state) => state.status);
  const close = useStore(store, (state) => state.close);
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
    case 'reconnecting':
    case 'seatLost':
      return <HostGoneScreen finalStandings={finalStandings} playerId={playerId} onLeave={close} />;
    case 'roomClosed':
      return (
        <HostGoneScreen
          heading="Room closed"
          finalStandings={finalStandings}
          playerId={playerId}
          onLeave={close}
        />
      );
    default: {
      const unreachable: never = status;
      return unreachable;
    }
  }
}
