import { createRootRouteWithContext, Link, Outlet } from '@tanstack/react-router';
import type { AppContext } from '../app/context';
import { ScreenFocusProvider, ScreenHeading } from '../screens/ScreenHeading';
import { useUnlockOnTap } from '../sound/useUnlockOnTap';

export const Route = createRootRouteWithContext<AppContext>()({
  component: RootComponent,
  notFoundComponent: NotFoundScreen,
});

function RootComponent() {
  const { sound } = Route.useRouteContext();
  useUnlockOnTap(sound.engine);
  return (
    <ScreenFocusProvider>
      <Outlet />
    </ScreenFocusProvider>
  );
}

function NotFoundScreen() {
  return (
    <main className="screen">
      <ScreenHeading page="Page not found" className="display">
        Page not found
      </ScreenHeading>
      <Link to="/" className="button button--primary">
        Go home
      </Link>
    </main>
  );
}
