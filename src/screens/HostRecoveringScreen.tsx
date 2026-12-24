import type { RoomCode } from '../domain/types';
import { ScreenHeading } from './ScreenHeading';

type HostRecoveringScreenProps = {
  readonly code: RoomCode;
  readonly timedOut: boolean;
  readonly onTryAgain: () => void;
  readonly onStartNew: () => void;
};

export function HostRecoveringScreen({
  code,
  timedOut,
  onTryAgain,
  onStartNew,
}: HostRecoveringScreenProps) {
  return (
    <main className="screen screen--host">
      <ScreenHeading page="Getting your room back" className="display">
        Getting your room back
      </ScreenHeading>
      <div aria-live="polite" aria-atomic="true">
        <p className="status-text">
          {timedOut
            ? `Room ${code} is still not free.`
            : `Waiting for room ${code} to come free. This can take a minute or two.`}
        </p>
      </div>
      {timedOut ? (
        <>
          <button type="button" className="button button--primary" onClick={onTryAgain}>
            Try again
          </button>
          <button type="button" className="button" onClick={onStartNew}>
            Start a new room
          </button>
        </>
      ) : null}
    </main>
  );
}
