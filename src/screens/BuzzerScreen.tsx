import { useEffect, useRef } from 'react';
import { useStore } from 'zustand';
import type { PlayerStore } from '../session/playerStore';
import { toStandings } from '../domain/ranking';
import { BuzzerStatus } from './BuzzerStatus';
import { deriveBuzzerView, type BuzzerView } from './buzzerView';
import { PlayerList } from './PlayerList';
import { ruleText } from './ruleText';
import { ScreenHeading } from './ScreenHeading';
import { Standings } from './Standings';
import { MuteChip } from '../sound/MuteChip';
import type { MuteStore } from '../sound/muteStore';
import { useBuzzPress } from './useBuzzPress';

type BuzzerScreenProps = {
  readonly store: PlayerStore;
  // The last known screen under a reconnecting notice: nothing here can be pressed.
  readonly offline?: boolean;
  readonly mute: MuteStore;
};

export function BuzzerScreen({ store, offline = false, mute }: BuzzerScreenProps) {
  const room = useStore(store, (state) => state.room);
  const playerId = useStore(store, (state) => state.playerId);
  const pressedOpening = useStore(store, (state) => state.pressedOpening);
  const buzz = useStore(store, (state) => state.buzz);
  const view = deriveBuzzerView(room, playerId, pressedOpening);
  // Taps stay live until the host confirms one, because it may have dropped the first.
  const canBuzz = !offline && view.kind === 'armed' && !view.isConfirmed;
  const ownScore = room?.started
    ? room.players.find((player) => player.id === playerId)?.score
    : undefined;

  const press = useBuzzPress(canBuzz, buzz);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!canBuzz) return;
    const focused = document.activeElement;
    if (focused !== document.body && !focused?.matches('h1')) return;
    buttonRef.current?.focus({ preventScroll: true });
  }, [canBuzz]);

  return (
    <>
      {view.kind === 'won' ? <div className="win-flash" aria-hidden="true" /> : null}
      <main
        className={offline ? 'screen screen--buzzer screen--under-notice' : 'screen screen--buzzer'}
      >
        <ScreenHeading
          page={room === null ? 'Buzzer' : `Room ${room.code}`}
          className="visually-hidden"
        >
          Buzzer
        </ScreenHeading>
        <div className="buzzer-status" aria-live="assertive">
          {offline && view.kind === 'armed' ? null : <BuzzerStatus view={view} />}
        </div>
        <button
          type="button"
          className={offline ? 'buzzer buzzer--waiting' : buzzerClassName(view)}
          ref={buttonRef}
          aria-disabled={!canBuzz}
          {...press}
        >
          Buzz
        </button>
        {ownScore === undefined ? null : (
          <p className="player-score">{`Your score: ${ownScore}`}</p>
        )}
        {view.kind === 'waiting' ? (
          <PlayerList players={room?.players ?? []} highlightId={playerId} />
        ) : null}
        {view.kind === 'between' ? (
          <Standings
            label="Standings"
            entries={toStandings(room?.players ?? [])}
            ownId={playerId}
            players={room?.players ?? []}
          />
        ) : null}
        {room === null ? null : <p className="status-text">{ruleText(room.settings.rebuzzRule)}</p>}
        <MuteChip mute={mute} />
      </main>
    </>
  );
}

function buzzerClassName(view: BuzzerView): string {
  switch (view.kind) {
    case 'waiting':
    case 'between':
      return 'buzzer buzzer--waiting';
    case 'armed':
      return view.hasBuzzed ? 'buzzer buzzer--pressed' : 'buzzer buzzer--armed';
    case 'won':
      return 'buzzer buzzer--slam';
    case 'rival':
      return 'buzzer buzzer--locked';
    case 'lockedOut':
      return 'buzzer buzzer--hazard';
    case 'late':
      return 'buzzer buzzer--late';
    default: {
      const unreachable: never = view;
      return unreachable;
    }
  }
}
