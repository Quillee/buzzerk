import { ScreenHeading } from '../screens/ScreenHeading';

export function ErrorFallback() {
  return (
    <main className="screen">
      <ScreenHeading page="Something went wrong" className="display">
        Something went wrong
      </ScreenHeading>
      <button
        type="button"
        className="button button--primary"
        onClick={() => window.location.reload()}
      >
        Reload
      </button>
    </main>
  );
}
