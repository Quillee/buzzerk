import { useEffect, useRef, useState } from 'react';
import { rankStandings } from '../domain/ranking';
import type { Barred, PlayerId, Standing } from '../domain/types';
import { pointsUnit } from './pointsText';

type StandingsProps = {
  readonly label: string;
  readonly entries: readonly Standing[];
  readonly ownId?: PlayerId | null;
  readonly barred?: readonly Barred[];
};

export function Standings({ label, entries, ownId, barred = [] }: StandingsProps) {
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
        return (
          <li
            key={playerId}
            className={isOwn ? 'standings__row standings__row--own' : 'standings__row'}
          >
            <span className="standings__rank">{rank}</span>
            <span className="standings__who">
              <span className="standings__name">{name}</span>
              {isOwn ? <span className="standings__mark">You</span> : null}
              {bar ? (
                <span className="standings__mark standings__mark--barred">
                  {barText(bar.reason)}
                </span>
              ) : null}
            </span>
            <span className="standings__score">
              {score}
              <span className="visually-hidden">{` ${pointsUnit(score)}`}</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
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
