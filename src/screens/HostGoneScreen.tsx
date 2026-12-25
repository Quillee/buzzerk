import type { PlayerId, Standing } from '../domain/types';
import { GuardedButton } from './GuardedButton';
import { ScreenHeading } from './ScreenHeading';
import { Standings } from './Standings';
import { DOUBLE_CLICK_SETTLE_MS, usePressGuard } from './usePressGuard';

type HostGoneScreenProps = {
  readonly heading?: string;
  readonly message?: string;
  readonly finalStandings?: readonly Standing[] | null;
  readonly playerId?: PlayerId | null;
  readonly onRetry?: (() => void) | undefined;
  readonly onLeave: () => void;
};

export function HostGoneScreen({
  heading = 'Host disconnected',
  message = 'The room has closed.',
  finalStandings = null,
  playerId = null,
  onRetry,
  onLeave,
}: HostGoneScreenProps) {
  // A player may still be tapping where the buzzer was.
  const guard = usePressGuard('host-gone', { settlesFirst: true });
  return (
    <main className={`screen ${finalStandings === null ? 'screen--gone' : 'screen--over'}`}>
      <ScreenHeading page={heading} className="display">
        {heading}
      </ScreenHeading>
      <p className="status-text">{message}</p>
      {finalStandings === null ? null : (
        <Standings label="Final standings" entries={finalStandings} ownId={playerId} />
      )}
      {onRetry === undefined ? null : (
        <button type="button" className="button button--primary" onClick={onRetry}>
          Try again
        </button>
      )}
      <GuardedButton
        guard={guard}
        className={onRetry === undefined ? 'button--primary' : ''}
        settleMs={DOUBLE_CLICK_SETTLE_MS}
        onPress={onLeave}
      >
        Join another room
      </GuardedButton>
    </main>
  );
}
