import { useId } from 'react';
import { winnersOf } from '../domain/ranking';
import type { PlayerId, Standing } from '../domain/types';
import type { MuteStore } from '../sound/muteStore';
import { MuteChip } from '../sound/MuteChip';
import { winnersText } from './gameText';
import { ScreenHeading } from './ScreenHeading';
import { Standings } from './Standings';

type GameOverScreenProps = {
  readonly standings: readonly Standing[];
  readonly playerId: PlayerId | null;
  readonly mute: MuteStore;
  // The last known result under a reconnecting notice: the page keeps clear of the notice.
  readonly underNotice?: boolean;
};

export function GameOverScreen({
  standings,
  playerId,
  mute,
  underNotice = false,
}: GameOverScreenProps) {
  const resultId = useId();
  return (
    <main
      className={underNotice ? 'screen screen--over screen--under-notice' : 'screen screen--over'}
    >
      {/* The heading takes the focus, so its description is how a screen reader hears the result. */}
      <ScreenHeading page="Game over" className="display display--hero tilt" describedBy={resultId}>
        Game over
      </ScreenHeading>
      <p id={resultId} className="winner-line">
        {winnerText(standings, playerId)}
      </p>
      <Standings label="Final standings" entries={standings} ownId={playerId} />
      <MuteChip mute={mute} />
    </main>
  );
}

function winnerText(standings: readonly Standing[], playerId: PlayerId | null): string {
  const winners = winnersOf(standings);
  if (winners.some((winner) => winner.playerId === playerId)) {
    return winners.length === 1 ? 'You win!' : 'You share the win';
  }
  return winnersText(winners.map((winner) => winner.name));
}
