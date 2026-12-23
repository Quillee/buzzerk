import type { Player, PlayerId } from '../domain/types';

type PlayerListProps = {
  readonly players: readonly Player[];
  readonly highlightId?: PlayerId | null;
};

export function PlayerList({ players, highlightId }: PlayerListProps) {
  return (
    <ul className="player-list" role="list" aria-label="Players">
      {players.length === 0 ? <li className="status-text">No players yet</li> : null}
      {players.map((player) => (
        <li key={player.id} className="player-list__item">
          {player.id === highlightId ? `${player.name} (you)` : player.name}
        </li>
      ))}
    </ul>
  );
}
