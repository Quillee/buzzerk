import { ScreenHeading } from './ScreenHeading';

type LandingScreenProps = {
  readonly onHost: () => void;
  readonly onJoin: () => void;
};

export function LandingScreen({ onHost, onJoin }: LandingScreenProps) {
  return (
    <main className="screen">
      <ScreenHeading page={null} className="wordmark">
        Buzzerk
      </ScreenHeading>
      <p className="status-text">First press wins, on any phone.</p>
      <div className="stack">
        <button type="button" className="button button--primary" onClick={onHost}>
          Host a game
        </button>
        <button type="button" className="button" onClick={onJoin}>
          Join a game
        </button>
      </div>
    </main>
  );
}
