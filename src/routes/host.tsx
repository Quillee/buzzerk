import { createFileRoute } from '@tanstack/react-router';
import { buildJoinUrl } from '../app/joinUrl';
import { useHostSession } from '../app/useHostSession';
import { HostScreen } from '../screens/HostScreen';
import { useDocumentTitle } from '../screens/ScreenHeading';

export const Route = createFileRoute('/host')({
  component: HostRoute,
});

function HostRoute() {
  const { transport } = Route.useRouteContext();
  const { store, restart } = useHostSession(transport);
  if (store === null) return <OpeningRoom />;
  const joinUrl = buildJoinUrl(window.location.host, import.meta.env.BASE_URL);
  return <HostScreen store={store} joinUrl={joinUrl} onRestart={restart} />;
}

// A plain h1: registering it would make the room heading look like a later screen.
function OpeningRoom() {
  useDocumentTitle('Host a game');
  return (
    <main className="screen screen--host">
      <h1 className="visually-hidden">Host a game</h1>
      <p className="status-text">Opening room…</p>
    </main>
  );
}
