import { useEffect, useRef, useState, type RefObject } from 'react';
import type { Clock } from '../session/clock';
import type { ReconnectReason } from '../session/playerStore';
import type { MuteStore } from '../sound/muteStore';
import { MuteChip } from '../sound/MuteChip';
import { ScreenHeading } from './ScreenHeading';

const COUNTDOWN_TICK_MS = 1_000;

type ReconnectingScreenProps = {
  readonly reason: ReconnectReason | null;
  readonly graceEndsAt: number | null;
  readonly now: Clock;
  readonly onRetry: () => void;
  readonly onLeave: () => void;
};

export function ReconnectingScreen({
  mute,
  ...props
}: ReconnectingScreenProps & { readonly mute: MuteStore }) {
  const copy = reconnectCopy(props.reason);
  return (
    <main className="screen screen--gone">
      <ScreenHeading page={copy.heading} className="display">
        {copy.heading}
      </ScreenHeading>
      <ReconnectingDetails {...props} />
      <MuteChip mute={mute} />
    </main>
  );
}

// For a player who has a last known screen: the notice sits above it instead of replacing it.
export function ReconnectingNotice(props: ReconnectingScreenProps) {
  const copy = reconnectCopy(props.reason);
  const noticeRef = useRef<HTMLElement>(null);
  useNoticeSpace(noticeRef);
  return (
    <section ref={noticeRef} className="reconnect-notice" aria-label="Connection">
      <ReconnectingDetails {...props} title={copy.heading} />
    </section>
  );
}

function useNoticeSpace(noticeRef: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const notice = noticeRef.current;
    if (notice === null || typeof ResizeObserver === 'undefined') return;
    const root = document.documentElement;
    const observer = new ResizeObserver(() => {
      root.style.setProperty('--reconnect-notice-height', `${notice.offsetHeight}px`);
    });
    observer.observe(notice, { box: 'border-box' });
    return () => {
      observer.disconnect();
      root.style.removeProperty('--reconnect-notice-height');
    };
  }, [noticeRef]);
}

function ReconnectingDetails({
  title,
  reason,
  graceEndsAt,
  now,
  onRetry,
  onLeave,
}: ReconnectingScreenProps & { readonly title?: string }) {
  const [, setTick] = useState(0);
  const isCounting = graceEndsAt !== null;

  useEffect(() => {
    if (!isCounting) return;
    const timer = setInterval(() => {
      setTick((tick) => tick + 1);
    }, COUNTDOWN_TICK_MS);
    return () => {
      clearInterval(timer);
    };
  }, [isCounting]);

  const copy = reconnectCopy(reason);
  const secondsLeft =
    graceEndsAt === null ? null : Math.max(0, Math.ceil((graceEndsAt - now()) / COUNTDOWN_TICK_MS));

  return (
    <>
      <div aria-live="polite" aria-atomic="true">
        {title === undefined ? null : <p className="reconnect-notice__title">{title}</p>}
        <p className="status-text">{copy.message}</p>
      </div>
      {secondsLeft === null ? null : (
        <p className="status-text">
          {secondsLeft === 1 ? '1 second left' : `${secondsLeft} seconds left`}
        </p>
      )}
      <button type="button" className="button button--primary" onClick={onRetry}>
        Try again
      </button>
      <button type="button" className="button" onClick={onLeave}>
        Leave
      </button>
    </>
  );
}

function reconnectCopy(reason: ReconnectReason | null): { heading: string; message: string } {
  switch (reason) {
    case 'reconnecting':
    case null:
      return { heading: 'Reconnecting', message: 'Trying to rejoin the room.' };
    case 'hostAway':
      return {
        heading: 'Host is away',
        message: 'The room is waiting for the host to come back.',
      };
    case 'noConnection':
      return {
        heading: 'No connection',
        message: 'Check your internet connection. Trying again.',
      };
    case 'hostUnreachable':
      return { heading: "Can't reach the host", message: 'The host did not answer. Trying again.' };
    default: {
      const unreachable: never = reason;
      return unreachable;
    }
  }
}
