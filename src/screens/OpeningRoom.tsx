import { useDocumentTitle } from './ScreenHeading';
import { OpeningStatus } from './OpeningStatus';

export function OpeningRoom() {
  useDocumentTitle('Host a game');
  return (
    <main className="screen">
      {/* A plain h1: registering it would make the room heading look like a later screen. */}
      <h1 className="visually-hidden">Host a game</h1>
      <OpeningStatus />
    </main>
  );
}
