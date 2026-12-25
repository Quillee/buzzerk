import { useStore } from 'zustand';
import type { RoomCode } from '../domain/types';
import type { AppSound } from '../app/sound';
import type { HostState, HostStatus, HostStore } from '../session/hostStore';
import { useRoomSounds, type RoomSoundSource } from '../sound/useRoomSounds';
import { hostFailureText } from './errorText';
import { HostClosedScreen } from './HostClosedScreen';
import { HostGame } from './HostGame';
import { ScreenHeading } from './ScreenHeading';

type HostScreenProps = {
  readonly store: HostStore;
  readonly joinUrl: string;
  readonly onRestart: () => void;
  readonly sound: AppSound;
};

const readHostRoom = (state: HostState): RoomSoundSource | null =>
  state.status === 'open' ? { room: state.room, listener: { kind: 'host' } } : null;

export function HostScreen({ store, joinUrl, onRestart, sound }: HostScreenProps) {
  useRoomSounds(store, sound.engine, readHostRoom);
  const status = useStore(store, (state) => state.status);
  const error = useStore(store, (state) => state.error);
  const persistence = useStore(store, (state) => state.persistence);
  const code = useStore(store, (state) => state.room.code);
  const finalStandings = useStore(store, ({ room }) =>
    room.phase === 'over' ? room.standings : null,
  );
  if (status === 'closed') {
    return <HostClosedScreen finalStandings={finalStandings} onRestart={onRestart} />;
  }
  const title = hostTitle(status, code);

  return (
    <main className={`screen screen--host${status === 'open' ? ' screen--host-game' : ''}`}>
      <ScreenHeading page={title} className="visually-hidden">
        {title}
      </ScreenHeading>
      {status === 'open' && persistence === 'failing' ? (
        <p role="status" className="notice notice--error">
          This room can&apos;t be saved on this device. Don&apos;t refresh this page.
        </p>
      ) : null}
      {status === 'open' ? <HostGame store={store} joinUrl={joinUrl} mute={sound.mute} /> : null}
      {status === 'opening' ? <p className="status-text">Opening room…</p> : null}
      {status === 'failed' ? (
        <>
          <p role="alert" className="notice notice--error">
            {hostFailureText(error)}
          </p>
          <button type="button" className="button button--primary" onClick={onRestart}>
            Try again
          </button>
        </>
      ) : null}
    </main>
  );
}

function hostTitle(status: Exclude<HostStatus, 'closed'>, code: RoomCode): string {
  switch (status) {
    case 'opening':
    case 'failed':
      return 'Host a game';
    case 'open':
      return `Room ${code}`;
    default: {
      const unreachable: never = status;
      return unreachable;
    }
  }
}
