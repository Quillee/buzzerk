import { createFileRoute } from '@tanstack/react-router';
import { buildJoinUrl } from '../app/joinUrl';
import { useHostSession } from '../app/useHostSession';
import { HostRecoveringScreen } from '../screens/HostRecoveringScreen';
import { HostScreen } from '../screens/HostScreen';
import { HostSettingsScreen } from '../screens/HostSettingsScreen';
import { HostStartScreen } from '../screens/HostStartScreen';
import { useDocumentTitle } from '../screens/ScreenHeading';

export const Route = createFileRoute('/host')({
  component: HostRoute,
});

function HostRoute() {
  const { transport, recovery, sound } = Route.useRouteContext();
  const session = useHostSession(transport, recovery);
  switch (session.kind) {
    case 'opening':
      return <OpeningRoom />;
    case 'settingUp':
      return <HostSettingsScreen onOpen={session.onOpen} />;
    case 'choosing':
      return (
        <HostStartScreen
          plan={session.plan}
          onResume={session.onResume}
          onStartNew={session.onStartNew}
        />
      );
    case 'gettingBack':
      return (
        <HostRecoveringScreen
          code={session.code}
          timedOut={session.timedOut}
          onTryAgain={session.onTryAgain}
          onStartNew={session.onStartNew}
        />
      );
    case 'hosting': {
      const joinUrl = buildJoinUrl(window.location.host, import.meta.env.BASE_URL);
      return (
        <HostScreen
          store={session.store}
          joinUrl={joinUrl}
          onRestart={session.restart}
          sound={sound}
        />
      );
    }
    default: {
      const unreachable: never = session;
      return unreachable;
    }
  }
}

// A plain h1: registering it would make the room heading look like a later screen.
function OpeningRoom() {
  useDocumentTitle('Host a game');
  return (
    <main className="screen">
      <h1 className="visually-hidden">Host a game</h1>
      <p role="status" className="status-text">
        Opening room…
      </p>
    </main>
  );
}
