import { Fragment, useMemo, useRef } from 'react';
import { useStore } from 'zustand';
import { toStandings } from '../domain/ranking';
import { MAX_PLAYERS, type Barred, type PlayerId, type RoomState } from '../domain/types';
import type { HostStore } from '../session/hostStore';
import type { MuteStore } from '../sound/muteStore';
import { MuteChip } from '../sound/MuteChip';
import { HostControls } from './HostControls';
import { HostStatus } from './HostStatus';
import { PlayerList } from './PlayerList';
import { ruleText } from './ruleText';
import { Standings } from './Standings';
import { useKeptFocus } from './useKeptFocus';
import { usePressGuard, type PressGuard } from './usePressGuard';

type HostGameProps = {
  readonly store: HostStore;
  readonly joinUrl: string;
  readonly mute: MuteStore;
};

export function HostGame({ store, joinUrl, mute }: HostGameProps) {
  const actions = useStore(store);
  const { room } = actions;
  const stage = `${room.phase}-${room.opening}`;
  const guard = usePressGuard(stage);
  const statusRef = useRef<HTMLDivElement>(null);
  const keptFocus = useKeptFocus(statusRef);
  const spelledCode = room.code.split('').join(' ');

  return (
    <div className="game-layout host-game">
      <div className="game-layout__controls">
        <div className="host-game__room">
          <p className="room-code" role="img" aria-label={`Room code ${spelledCode}`}>
            {room.code}
          </p>
          <div className="host-game__details">
            <p className="host-game__join">
              Join at <JoinAddress url={joinUrl} />
            </p>
            {actions.persistence === 'failing' ? (
              <p role="status" className="notice notice--error host-game__notice">
                This room can&apos;t be saved on this device. Don&apos;t refresh this page.
              </p>
            ) : null}
          </div>
        </div>
        <div
          ref={statusRef}
          className="host-game__status"
          role="region"
          aria-label="Game status"
          tabIndex={-1}
        >
          <div className="stack" aria-live="polite" aria-atomic="true">
            <HostStatus room={room} />
          </div>
        </div>
        <div key={stage} className="host-controls" {...keptFocus}>
          <HostControls room={room} actions={actions} guard={guard} />
        </div>
      </div>
      <div className="game-layout__standings">
        <div className="host-game__count">
          <p className="status-text">{`${room.players.length} of ${MAX_PLAYERS} players`}</p>
          <MuteChip mute={mute} />
        </div>
        <Scores
          room={room}
          onRemove={actions.removePlayer}
          onEditScore={actions.editScore}
          guard={guard}
        />
        <p className="status-text">{ruleText(room.settings.rebuzzRule)}</p>
      </div>
    </div>
  );
}

function JoinAddress({ url }: { readonly url: string }) {
  return url.split(/(?<=\/)/).map((segment, index) => (
    <Fragment key={index}>
      {segment}
      {segment.endsWith('/') ? <wbr /> : null}
    </Fragment>
  ));
}

type ScoresProps = {
  readonly room: RoomState;
  readonly onRemove: (playerId: PlayerId) => void;
  readonly onEditScore: (playerId: PlayerId, score: number) => void;
  readonly guard: PressGuard;
};

function Scores({ room, onRemove, onEditScore, guard }: ScoresProps) {
  const standings = room.phase === 'over' ? room.standings : null;
  const entries = useMemo(() => standings ?? toStandings(room.players), [standings, room.players]);
  if (room.phase === 'idle' && !room.started) {
    return <PlayerList players={room.players} onRemove={onRemove} />;
  }
  if (entries.length === 0) return <p className="status-text">No players</p>;
  return (
    <Standings
      label={room.phase === 'over' ? 'Final standings' : 'Standings'}
      entries={entries}
      barred={barsInForce(room)}
      players={room.players}
      onRemove={room.phase === 'over' ? undefined : onRemove}
      scoreEdit={
        room.phase === 'over' ? undefined : { guard, opening: room.opening, onEdit: onEditScore }
      }
    />
  );
}

function barsInForce(room: RoomState): readonly Barred[] {
  switch (room.phase) {
    case 'armed':
    case 'locked':
      return room.barred;
    case 'idle': // Kept only so that undo can bring them back.
    case 'over':
      return [];
    default: {
      const unreachable: never = room;
      return unreachable;
    }
  }
}
