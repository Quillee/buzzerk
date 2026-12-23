import type { ReactNode } from 'react';
import type { BuzzerView, LastResult } from './buzzerView';
import { verdictWords } from './gameText';
import { pointsText } from './pointsText';

export function BuzzerStatus({ view }: { readonly view: BuzzerView }) {
  switch (view.kind) {
    case 'waiting':
      return <StatusLines main="Waiting for the host" />;
    case 'between':
      return <BetweenStatus last={view.last} />;
    case 'armed':
      return (
        <>
          {view.hasBuzzed ? (
            <p className="status-text">Buzzed! Checking who was first</p>
          ) : (
            <p className="armed-indicator">
              <span className="armed-indicator__dot" aria-hidden="true" />
              Buzzer is open
            </p>
          )}
          <Detail>
            {view.wrongName === null ? null : `${view.wrongName} ${verdictWords('incorrect')}`}
          </Detail>
        </>
      );
    case 'won':
      return <h2 className="display display--hero won-title">You're up!</h2>;
    case 'rival':
      return <StatusLines main={`${view.winnerName} buzzed first`} />;
    case 'lockedOut':
      return (
        <StatusLines
          main="Locked out for this question"
          detail={
            buzzedFirst(view.winnerName) ?? (view.wasJustWrong ? 'Your answer was wrong' : null)
          }
        />
      );
    case 'late':
      return (
        <StatusLines
          main="You're in from the next question"
          detail={buzzedFirst(view.winnerName)}
        />
      );
    default: {
      const unreachable: never = view;
      return unreachable;
    }
  }
}

function BetweenStatus({ last }: { readonly last: LastResult | null }) {
  if (last === null) return <StatusLines main="Question ended" detail="Waiting for the host" />;
  switch (last.verdict) {
    case 'correct':
      return (
        <StatusLines
          main={`${last.name} ${verdictWords(last.verdict)}: ${pointsText(last.points)}`}
        />
      );
    case 'incorrect':
      return (
        <StatusLines main="Nobody got it" detail={last.isOwn ? 'Your answer was wrong' : null} />
      );
    default: {
      const unreachable: never = last;
      return unreachable;
    }
  }
}

function buzzedFirst(winnerName: string | null): string | null {
  return winnerName === null ? null : `${winnerName} buzzed first`;
}

function StatusLines({
  main,
  detail = null,
}: {
  readonly main: string;
  readonly detail?: string | null;
}) {
  return (
    <>
      <p className="status-text">{main}</p>
      <Detail>{detail}</Detail>
    </>
  );
}

function Detail({ children }: { readonly children: ReactNode }) {
  if (children === null) return null;
  return <p className="status-text buzzer-status__detail">{children}</p>;
}
