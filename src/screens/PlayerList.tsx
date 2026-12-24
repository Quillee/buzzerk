import type { Player, PlayerId } from '../domain/types';

type PlayerListProps = {
  readonly players: readonly Player[];
  readonly highlightId?: PlayerId | null;
  readonly onRemove?: ((playerId: PlayerId) => void) | undefined;
};

export function PlayerList({ players, highlightId, onRemove }: PlayerListProps) {
  return (
    <ul className="player-list" role="list" aria-label="Players">
      {players.length === 0 ? <li className="status-text">No players yet</li> : null}
      {players.map((player) => {
        const away = player.presence === 'away';
        return (
          <li
            key={player.id}
            className={away ? 'player-list__item player-list__item--away' : 'player-list__item'}
          >
            <span className="player-list__name">
              {player.id === highlightId ? `${player.name} (you)` : player.name}
            </span>
            {away ? <span className="player-list__presence">away</span> : null}
            {away && onRemove !== undefined ? (
              <button
                type="button"
                className="button player-list__remove"
                aria-label={`Remove ${player.name}`}
                onClick={() => {
                  onRemove(player.id);
                }}
              >
                Remove
              </button>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
