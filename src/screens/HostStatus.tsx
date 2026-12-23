import { winnersOf } from '../domain/ranking';
import type { Judgment, Player, RoomState, Standing } from '../domain/types';
import { findWinnerName } from './buzzerView';
import { verdictWords, winnersText } from './gameText';
import { pointsText } from './pointsText';

const LONG_NAME_WIDTH = 12;
const MANY_WINNERS = 4;

export function HostStatus({ room }: { readonly room: RoomState }) {
  switch (room.phase) {
    case 'idle':
      return room.started ? (
        <LastResult players={room.players} judgment={room.lastJudgment} />
      ) : (
        <p className="status-text">Lobby is open</p>
      );
    case 'armed':
      return (
        <>
          <p className="armed-indicator">
            <span className="armed-indicator__dot" aria-hidden="true" />
            Buzzer is open
          </p>{' '}
          {room.lastJudgment ? (
            <p className="status-text">
              <Verdict players={room.players} judgment={room.lastJudgment} />
            </p>
          ) : null}
        </>
      );
    case 'locked':
      return <BuzzWinner name={findWinnerName(room.players, room.winnerId)} />;
    case 'over':
      return <GameResult standings={room.standings} />;
    default: {
      const unreachable: never = room;
      return unreachable;
    }
  }
}

function BuzzWinner({ name }: { readonly name: string }) {
  const size = isLong(name) ? ' host-game__name--long' : '';
  return (
    <>
      <h2 className={`display display--hero tilt host-game__name${size}`}>{name}</h2>{' '}
      <p className="status-text">buzzed first</p>
    </>
  );
}

type LastResultProps = {
  readonly players: readonly Player[];
  readonly judgment: Judgment | null;
};

function LastResult({ players, judgment }: LastResultProps) {
  if (judgment === null) return <h2 className="display">Question ended</h2>;
  return (
    <>
      <h2 className="display">
        <Verdict players={players} judgment={judgment} />
      </h2>{' '}
      <p className="status-text">{consequenceText(judgment)}</p>
    </>
  );
}

type VerdictProps = { readonly players: readonly Player[]; readonly judgment: Judgment };

function Verdict({ players, judgment }: VerdictProps) {
  const name = findWinnerName(players, judgment.playerId);
  const size = isLong(name) ? ' host-game__name--long' : '';
  return (
    <span className={`host-game__verdict${size}`}>
      <span className="host-game__name">{name}</span> {verdictWords(judgment.verdict)}
    </span>
  );
}

// The display font covers Latin only; letters from the fallback fonts are about twice as wide.
function isLong(name: string): boolean {
  const width = [...name].reduce((sum, letter) => sum + (letter > '\u024f' ? 2 : 1), 0);
  return width > LONG_NAME_WIDTH;
}

function consequenceText({ verdict, points }: Judgment): string {
  if (verdict === 'incorrect') return 'Nobody else can buzz';
  return pointsText(points);
}

function GameResult({ standings }: { readonly standings: readonly Standing[] }) {
  return (
    <>
      <h2 className="display display--hero tilt host-game__over">Game over</h2>{' '}
      <WinnersLine standings={standings} />
    </>
  );
}

export function WinnersLine({ standings }: { readonly standings: readonly Standing[] }) {
  const names = winnersOf(standings).map(({ name }) => name);
  const size = names.length >= MANY_WINNERS ? ' host-game__winners--many' : '';
  return <p className={`host-game__winners${size}`}>{winnersText(names)}</p>;
}
