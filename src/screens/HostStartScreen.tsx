import type { HostStartPlan } from '../session/hostRecovery';
import { ScreenHeading } from './ScreenHeading';

// A saved room can also vanish between the offer and the click.
export type StartScreenPlan =
  | Exclude<HostStartPlan, { readonly kind: 'cannotResume' }>
  | {
      readonly kind: 'cannotResume';
      readonly reason:
        Extract<HostStartPlan, { readonly kind: 'cannotResume' }>['reason'] | 'missing';
    };

type HostStartScreenProps = {
  readonly plan: StartScreenPlan;
  readonly onResume: () => void;
  readonly onStartNew: () => void;
};

export function HostStartScreen({ plan, onResume, onStartNew }: HostStartScreenProps) {
  if (plan.kind === 'newRoom' || (plan.kind === 'resume' && plan.automatic)) return null;
  const heading = (
    <ScreenHeading page="Host a game" className="display">
      Host a game
    </ScreenHeading>
  );
  const startNew = (
    <button type="button" className="button" onClick={onStartNew}>
      Start a new room
    </button>
  );
  switch (plan.kind) {
    case 'resume':
      return (
        <main className="screen screen--host">
          {heading}
          <p className="status-text">
            {`This browser saved a room with ${countText(plan.playerCount)}.`}
          </p>
          <button type="button" className="button button--primary" onClick={onResume}>
            {`Resume room ${plan.code}`}
          </button>
          {startNew}
        </main>
      );
    case 'openElsewhere':
      return (
        <main className="screen screen--host">
          {heading}
          <p className="status-text">{`Room ${plan.code} is open in another tab.`}</p>
          {startNew}
        </main>
      );
    case 'cannotResume':
      return (
        <main className="screen screen--host">
          {heading}
          <p className="status-text">{cannotResumeText(plan.reason)}</p>
          {startNew}
        </main>
      );
    default: {
      const unreachable: never = plan;
      return unreachable;
    }
  }
}

function countText(count: number): string {
  return count === 1 ? '1 player' : `${count} players`;
}

function cannotResumeText(
  reason: Extract<StartScreenPlan, { kind: 'cannotResume' }>['reason'],
): string {
  switch (reason) {
    case 'corrupt':
    case 'wrongVersion':
    case 'invalidRoom':
      return 'The saved room could not be read, so it cannot be resumed.';
    case 'expired':
      return 'The saved room is older than 12 hours, so it cannot be resumed.';
    case 'clockSkew':
      return 'The saved room is dated in the future, so it cannot be resumed.';
    case 'storageUnavailable':
      return 'This browser cannot read the saved room, so it cannot be resumed.';
    case 'missing':
      return 'The saved room is gone, so it cannot be resumed.';
    case 'locksUnavailable':
      return 'This page cannot lock the room, so it cannot be resumed here.';
    default: {
      const unreachable: never = reason;
      return unreachable;
    }
  }
}
