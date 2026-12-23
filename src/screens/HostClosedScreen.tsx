import type { Standing } from '../domain/types';
import { GuardedButton } from './GuardedButton';
import { WinnersLine } from './HostStatus';
import { ScreenHeading } from './ScreenHeading';
import { Standings } from './Standings';
import { DOUBLE_CLICK_SETTLE_MS, usePressGuard } from './usePressGuard';

type HostClosedScreenProps = {
  readonly finalStandings: readonly Standing[] | null;
  readonly onRestart: () => void;
};

export function HostClosedScreen({ finalStandings, onRestart }: HostClosedScreenProps) {
  // A double click on Close room must not leave this screen at once.
  const guard = usePressGuard('closed', { settlesFirst: true });
  const heading = (
    <ScreenHeading page="Room closed" className="display">
      Room closed
    </ScreenHeading>
  );
  const restart = (
    <GuardedButton
      guard={guard}
      className="button--primary"
      settleMs={DOUBLE_CLICK_SETTLE_MS}
      onPress={onRestart}
    >
      Open a new room
    </GuardedButton>
  );
  if (finalStandings === null) {
    return (
      <main className="screen screen--host">
        {heading}
        {restart}
      </main>
    );
  }
  return (
    <main className="screen screen--host">
      <div className="game-layout host-game">
        <div className="game-layout__controls">
          {heading}
          <WinnersLine standings={finalStandings} />
          {restart}
        </div>
        <div className="game-layout__standings">
          <Standings label="Final standings" entries={finalStandings} />
        </div>
      </div>
    </main>
  );
}
