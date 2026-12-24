import { useEffect, useState } from 'react';
import type { Clock } from '../session/clock';
import type { ReconnectReason } from '../session/playerStore';
import { ScreenHeading } from './ScreenHeading';

const COUNTDOWN_TICK_MS = 1_000;

type ReconnectingScreenProps = {
  readonly reason: ReconnectReason | null;
  readonly graceEndsAt: number | null;
  readonly now: Clock;
  readonly onRetry: () => void;
  readonly onLeave: () => void;
};

export function ReconnectingScreen({
  reason,
  graceEndsAt,
  now,
  onRetry,
  onLeave,
}: ReconnectingScreenProps) {
  const [, setTick] = useState(0);
  const isCounting = graceEndsAt !== null;

  useEffect(() => {
    if (!isCounting) return;
    const timer = setInterval(() => {
      setTick((tick) => tick + 1);
    }, COUNTDOWN_TICK_MS);
    return () => {
      clearInterval(timer);
    };
  }, [isCounting]);

  const copy = reconnectCopy(reason);
  const secondsLeft =
    graceEndsAt === null ? null : Math.max(0, Math.ceil((graceEndsAt - now()) / COUNTDOWN_TICK_MS));

  return (
    <main className="screen screen--gone">
      <ScreenHeading page={copy.heading} className="display">
        {copy.heading}
      </ScreenHeading>
      <div aria-live="polite" aria-atomic="true">
        <p className="status-text">{copy.message}</p>
      </div>
      {secondsLeft === null ? null : (
        <p className="status-text">
          {secondsLeft === 1 ? '1 second left' : `${secondsLeft} seconds left`}
        </p>
      )}
      <button type="button" className="button button--primary" onClick={onRetry}>
        Try again
      </button>
      <button type="button" className="button" onClick={onLeave}>
        Leave
      </button>
    </main>
  );
}

function reconnectCopy(reason: ReconnectReason | null): { heading: string; message: string } {
  switch (reason) {
    case 'reconnecting':
    case null:
      return { heading: 'Reconnecting', message: 'Trying to rejoin the room.' };
    case 'hostAway':
      return {
        heading: 'Host is away',
        message: 'The room is waiting for the host to come back.',
      };
    case 'noConnection':
      return {
        heading: 'No connection',
        message: 'Check your internet connection. Trying again.',
      };
    case 'hostUnreachable':
      return { heading: "Can't reach the host", message: 'The host did not answer. Trying again.' };
    default: {
      const unreachable: never = reason;
      return unreachable;
    }
  }
}
