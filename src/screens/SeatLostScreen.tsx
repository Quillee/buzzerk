import type { SeatLostReason } from '../session/playerStore';
import { ScreenHeading } from './ScreenHeading';

type SeatLostScreenProps = {
  readonly reason: SeatLostReason | null;
  readonly onLeave: () => void;
};

export function SeatLostScreen({ reason, onLeave }: SeatLostScreenProps) {
  const copy = seatLostCopy(reason);
  return (
    <main className="screen screen--gone">
      <ScreenHeading page={copy.heading} className="display">
        {copy.heading}
      </ScreenHeading>
      <div aria-live="polite" aria-atomic="true">
        <p className="status-text">{copy.message}</p>
      </div>
      <button type="button" className="button button--primary" onClick={onLeave}>
        Leave
      </button>
    </main>
  );
}

function seatLostCopy(reason: SeatLostReason | null): { heading: string; message: string } {
  switch (reason) {
    case 'seatGone':
    case null:
      return {
        heading: 'Your seat is gone',
        message: 'The host removed your place in this room. Join again to play.',
      };
    case 'replaced':
      return {
        heading: 'Playing in another tab',
        message: "You're playing in another tab. Use that one, or leave this page.",
      };
    case 'proofFailed':
      return {
        heading: 'Could not prove your seat',
        message: 'This device could not confirm your place in the room. Join again to play.',
      };
    case 'insecurePage':
      return {
        heading: 'This page is not secure',
        message: 'Open the game over HTTPS to get your place back. Join again to play.',
      };
    default: {
      const unreachable: never = reason;
      return unreachable;
    }
  }
}
