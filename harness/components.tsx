import '@fontsource/bebas-neue/400.css';
import '@fontsource/space-grotesk/400.css';
import '@fontsource/space-grotesk/700.css';
import '../src/styles/index.css';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { createStore } from 'zustand/vanilla';
import {
  DEFAULT_ROOM_SETTINGS,
  type PlayerId,
  type RoomCode,
  type RoomState,
} from '../src/domain/types';
import { HostScreen } from '../src/screens/HostScreen';
import { OpeningRoom } from '../src/screens/OpeningRoom';
import { Standings as LiveStandings } from '../src/screens/Standings';
import type { HostPersistence, HostState } from '../src/session/hostStore';
import { createFakeSound } from '../src/app/fakeSound';
import { STATE_VIEWS } from './states';

declare global {
  interface Window {
    showHostRoom?: (room: RoomState) => void;
    showHostPersistence?: (persistence: HostPersistence) => void;
  }
}

type Row = {
  readonly rank: number;
  readonly name: string;
  readonly score: number;
  readonly own?: boolean;
  readonly barred?: string;
};

const WIDE_NAME = 'W'.repeat(20);

const ROWS: readonly Row[] = [
  { rank: 1, name: WIDE_NAME, score: 999, own: true, barred: 'Locked out' },
  { rank: 2, name: 'Ada', score: 45 },
  { rank: 2, name: 'Ben', score: 45, barred: 'Sitting out' },
  ...Array.from({ length: 9 }, (_, index) => ({
    rank: index + 4,
    name: `Long player names ${String(index + 4).padStart(2, '0')}`,
    score: 9 - index,
  })),
];

function Standings() {
  return (
    <ol className="standings" role="list" aria-label="Standings">
      {ROWS.map((row) => (
        <li
          key={row.name}
          className={row.own ? 'standings__row standings__row--own' : 'standings__row'}
        >
          <span className="standings__rank">{row.rank}</span>
          <span className="standings__who">
            <span className="standings__name">{row.name}</span>
            {row.own ? <span className="standings__mark">You</span> : null}
            {row.barred ? (
              <span className="standings__mark standings__mark--barred">{row.barred}</span>
            ) : null}
          </span>
          <span className="standings__score">{row.score}</span>
        </li>
      ))}
    </ol>
  );
}

type BuzzerStateProps = {
  readonly status: ReactNode;
  readonly buzzer: string;
  readonly children?: ReactNode;
};

function BuzzerState({ status, buzzer, children }: BuzzerStateProps) {
  return (
    <main className="screen screen--buzzer">
      <h1 className="visually-hidden">Buzzer</h1>
      <div className="buzzer-status">{status}</div>
      <button type="button" className={`buzzer ${buzzer}`}>
        Buzz
      </button>
      {children}
    </main>
  );
}

function HostView() {
  return (
    <main className="screen screen--host">
      <div className="game-layout">
        <div className="game-layout__controls">
          <p className="room-code">WXYZ</p>
          <p>Join at https://example.com/buzzerk/join?code=WXYZ</p>
          <h2 className="display display--hero tilt">Ada</h2>
          <div className="judgment">
            <button type="button" className="button button--correct">
              Correct
            </button>
            <button type="button" className="button button--incorrect">
              Incorrect
            </button>
          </div>
          <div className="judgment">
            <button type="button" className="button button--correct" disabled>
              Correct
            </button>
            <button type="button" className="button button--incorrect" disabled>
              Incorrect
            </button>
          </div>
          <button type="button" className="button button--quiet">
            End game
          </button>
          <button type="button" className="button button--quiet button--confirm">
            Press again to close room
          </button>
        </div>
        <div className="game-layout__standings">
          <p className="status-text">12 of 12 players</p>
          <Standings />
        </div>
      </div>
    </main>
  );
}

// The real host screen, with the test choosing the room it shows.
function HostGameView({
  joinUrl = 'https://example.github.io/buzzerk/join',
}: {
  readonly joinUrl?: string;
}) {
  return (
    <HostScreen sound={createFakeSound()} store={hostStore} joinUrl={joinUrl} onRestart={ignore} />
  );
}

const WAITING_ENTRIES = ROWS.map((row, index) => ({
  playerId: `row${index}` as PlayerId,
  name: row.name,
  score: row.score,
}));
const WAITING_OWN_ID = `row${ROWS.findIndex((row) => row.own === true)}` as PlayerId;

const ignore = () => undefined;
const hostStore = createStore<HostState>()(() => ({
  status: 'open',
  error: null,
  persistence: 'off',
  room: {
    code: 'WXYZ' as RoomCode,
    settings: DEFAULT_ROOM_SETTINGS,
    players: [],
    started: false,
    opening: 0,
    barred: [],
    lastJudgment: null,
    phase: 'idle',
    interrupted: false,
  },
  arm: ignore,
  judge: ignore,
  undoJudgment: ignore,
  editScore: ignore,
  endQuestion: ignore,
  endGame: ignore,
  removePlayer: ignore,
  startNewGame: ignore,
  closeRoom: ignore,
  close: () => Promise.resolve(),
}));
window.showHostRoom = (room) => {
  hostStore.setState({ room });
};
window.showHostPersistence = (persistence) => {
  hostStore.setState({ persistence });
};

const VIEWS: Readonly<Record<string, () => ReactNode>> = {
  ...STATE_VIEWS,
  waiting: () => (
    <BuzzerState
      status={<p className="status-text">Waiting for the host</p>}
      buzzer="buzzer--waiting"
    >
      <LiveStandings label="Standings" entries={WAITING_ENTRIES} ownId={WAITING_OWN_ID} />
    </BuzzerState>
  ),
  won: () => (
    <>
      <div className="win-flash" aria-hidden="true" />
      <BuzzerState
        status={<h2 className="display display--hero won-title">You're up!</h2>}
        buzzer="buzzer--slam"
      />
    </>
  ),
  rival: () => (
    <BuzzerState status={<p className="status-text">Ada buzzed first</p>} buzzer="buzzer--locked" />
  ),
  'locked-out': () => (
    <BuzzerState
      status={<p className="status-text">Locked out for this question</p>}
      buzzer="buzzer--hazard"
    />
  ),
  late: () => (
    <BuzzerState
      status={<p className="status-text">You're in from the next question</p>}
      buzzer="buzzer--late"
    />
  ),
  'host-route-opening': () => <OpeningRoom />,
  host: () => <HostView />,
  'host-game': () => <HostGameView />,
  'host-game-long-address': () => (
    <HostGameView joinUrl={`https://${'h'.repeat(60)}.example.io/buzzerk/join`} />
  ),
};

function Index() {
  return (
    <main className="screen">
      <h1 className="display">Component gallery</h1>
      {Object.keys(VIEWS).map((name) => (
        <a key={name} className="button" href={`?view=${name}`}>
          {name}
        </a>
      ))}
    </main>
  );
}

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Root element #root not found');
}

const view = VIEWS[new URLSearchParams(window.location.search).get('view') ?? ''];

createRoot(rootElement).render(view ? view() : <Index />);
