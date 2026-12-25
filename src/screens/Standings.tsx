import { useEffect, useRef, useState } from 'react';
import { rankStandings } from '../domain/ranking';
import type { Barred, Player, PlayerId, Standing } from '../domain/types';
import { pointsUnit } from './pointsText';
import { RemovePlayerControl } from './RemovePlayerControl';
import { ScoreEditControl } from './ScoreEditControl';
import type { PressGuard } from './usePressGuard';

type StandingsProps = {
  readonly label: string;
  readonly entries: readonly Standing[];
  readonly ownId?: PlayerId | null;
  readonly barred?: readonly Barred[];
  // Where a player is away, the row says so; the host may also remove them.
  readonly players?: readonly Player[];
  readonly onRemove?: ((playerId: PlayerId) => void) | undefined;
  // The host taps a score to set it by hand.
  readonly scoreEdit?:
    | {
        readonly guard: PressGuard;
        readonly opening: number;
        readonly onEdit: (playerId: PlayerId, score: number) => void;
      }
    | undefined;
};

export function Standings({
  label,
  entries,
  ownId,
  barred = [],
  players = [],
  onRemove,
  scoreEdit,
}: StandingsProps) {
  const listRef = useRef<HTMLOListElement>(null);
  const [isCutOff, setIsCutOff] = useState(false);

  // The observer reports once when it starts, so new entries are measured as well as resizes.
  useEffect(() => {
    const list = listRef.current;
    if (list === null || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      setIsCutOff(list.scrollHeight > list.clientHeight);
    });
    observer.observe(list);
    return () => {
      observer.disconnect();
    };
  }, [entries]);

  return (
    <ol
      ref={listRef}
      className="standings"
      role="list"
      aria-label={label}
      tabIndex={isCutOff ? 0 : undefined}
    >
      {rankStandings(entries).map(({ playerId, name, score, rank }) => {
        const isOwn = playerId === ownId;
        const bar = barred.find((candidate) => candidate.playerId === playerId);
        const away = players.some((entry) => entry.id === playerId && entry.presence === 'away');
        return (
          <li key={playerId} className={rowClassName(isOwn, away)}>
            <span className="standings__rank">{rank}</span>
            <span className="standings__who">
              <span className="standings__name">{name}</span>
              {isOwn ? <span className="standings__mark">You</span> : null}
              {bar ? (
                <span className="standings__mark standings__mark--barred">
                  {barText(bar.reason)}
                </span>
              ) : null}
              {away ? <span className="standings__mark standings__mark--away">Away</span> : null}
            </span>
            {away && onRemove !== undefined ? (
              <RemovePlayerControl
                name={name}
                onConfirm={() => {
                  onRemove(playerId);
                }}
              />
            ) : null}
            {scoreEdit === undefined ? (
              <span className="standings__score">
                {score}
                <span className="visually-hidden">{` ${pointsUnit(score)}`}</span>
              </span>
            ) : (
              <ScoreEditControl
                name={name}
                score={score}
                opening={scoreEdit.opening}
                guard={scoreEdit.guard}
                onConfirm={(next) => {
                  scoreEdit.onEdit(playerId, next);
                }}
              />
            )}
          </li>
        );
      })}
    </ol>
  );
}

function rowClassName(isOwn: boolean, away: boolean): string {
  return ['standings__row', isOwn ? 'standings__row--own' : '', away ? 'standings__row--away' : '']
    .filter((name) => name !== '')
    .join(' ');
}

function barText(reason: Barred['reason']): string {
  switch (reason) {
    case 'incorrect':
      return 'Locked out';
    case 'joinedLate':
      return 'Sitting out';
    default: {
      const unreachable: never = reason;
      return unreachable;
    }
  }
}
