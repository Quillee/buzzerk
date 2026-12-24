import type { PlayerId, Standing } from '../domain/types';
import type { ClosedReason } from '../session/playerStore';
import { HostGoneScreen } from './HostGoneScreen';

type RoomClosedScreenProps = {
  readonly reason: ClosedReason | null;
  readonly finalStandings: readonly Standing[] | null;
  readonly playerId: PlayerId | null;
  readonly onRetry: () => void;
  readonly onLeave: () => void;
};

export function RoomClosedScreen({
  reason,
  finalStandings,
  playerId,
  onRetry,
  onLeave,
}: RoomClosedScreenProps) {
  const copy = roomClosedCopy(reason);
  return (
    <HostGoneScreen
      heading={copy.heading}
      message={copy.message}
      finalStandings={finalStandings}
      playerId={playerId}
      onRetry={onRetry}
      onLeave={onLeave}
    />
  );
}

function roomClosedCopy(reason: ClosedReason | null): { heading: string; message: string } {
  switch (reason) {
    case 'hostClosed':
    case null:
      return {
        heading: 'Room closed',
        message: reason === null ? 'The room has closed.' : 'The host closed the room.',
      };
    case 'hostDidNotReturn':
      return { heading: 'Room closed', message: 'The host did not come back.' };
    case 'roomNotFound':
      return { heading: 'Room not found', message: 'Check the code, or join another room.' };
    case 'brokerUnreachable':
      return {
        heading: "Can't reach the connection service",
        message: 'Check your internet and try again.',
      };
    case 'hostUnreachable':
      return {
        heading: "Can't reach the host",
        message: 'The host did not answer. Try again later.',
      };
    default: {
      const unreachable: never = reason;
      return unreachable;
    }
  }
}
