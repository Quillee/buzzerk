import type { PlayerId, RoomCode } from '../domain/types';
import type { SeatOffer } from '../recovery/savedSessions';

type SeatOffersProps = {
  readonly code: RoomCode;
  readonly offers: readonly SeatOffer[];
  readonly claimSeat: (code: RoomCode, playerId: PlayerId) => void;
};

export function SeatOffers({ code, offers, claimSeat }: SeatOffersProps) {
  if (offers.length === 0) return null;
  return (
    <ul className="player-list" role="list" aria-label="Saved seats">
      {offers.map((offer) => (
        <li key={offer.playerId}>
          <button
            type="button"
            className="button"
            onClick={() => {
              claimSeat(code, offer.playerId);
            }}
          >
            {`Rejoin as ${offer.name}?`}
          </button>
        </li>
      ))}
    </ul>
  );
}
