import { useEffect, type KeyboardEvent, type ReactNode } from 'react';
import { DOUBLE_CLICK_SETTLE_MS, type PressGuard, type PressRules } from './usePressGuard';

export const CONFIRM_EXPIRES_MS = 4_000;

type GuardedButtonProps = PressRules & {
  readonly guard: PressGuard;
  readonly className: string;
  readonly disabled?: boolean;
  readonly describedBy?: string | undefined;
  readonly onPress: () => void;
  readonly children: ReactNode;
};

function ignoreHeldEnter(event: KeyboardEvent) {
  if (event.repeat && event.key === 'Enter') event.preventDefault();
}

export function GuardedButton({
  guard,
  className,
  disabled = false,
  describedBy,
  settleMs,
  place,
  onPress,
  children,
}: GuardedButtonProps) {
  return (
    <button
      type="button"
      className={`button ${className}`}
      disabled={disabled}
      aria-describedby={describedBy}
      onKeyDown={ignoreHeldEnter}
      onClick={(event) => {
        if (guard.accepts(event, { settleMs, place })) onPress();
      }}
    >
      {children}
    </button>
  );
}

export type Confirmation = {
  readonly label: string;
  readonly hasExpired: boolean;
};

type ConfirmButtonProps = {
  // Shared by the buttons of a screen, so that asking one question cancels the other.
  readonly confirmation: Confirmation | null;
  readonly setConfirmation: (confirmation: Confirmation) => void;
  readonly guard: PressGuard;
  readonly className: string;
  readonly label: string;
  readonly confirmLabel: string;
  readonly onConfirm: () => void;
};

export function ConfirmButton({
  confirmation,
  setConfirmation,
  guard,
  className,
  label,
  confirmLabel,
  onConfirm,
}: ConfirmButtonProps) {
  const own = confirmation?.label === label ? confirmation : null;
  const isAsking = own !== null && !own.hasExpired;

  useEffect(() => {
    if (!isAsking) return;
    const timer = setTimeout(() => {
      setConfirmation({ label, hasExpired: true });
    }, CONFIRM_EXPIRES_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [isAsking, label, setConfirmation]);

  function press() {
    if (isAsking) {
      onConfirm();
      return;
    }
    guard.restart();
    setConfirmation({ label, hasExpired: false });
  }

  return (
    <>
      <GuardedButton
        guard={guard}
        className={`button--quiet ${isAsking ? 'button--confirm ' : ''}${className}`}
        settleMs={isAsking ? DOUBLE_CLICK_SETTLE_MS : undefined}
        onPress={press}
      >
        {isAsking ? confirmLabel : label}
      </GuardedButton>
      <span className="visually-hidden" role="status">
        {isAsking ? confirmLabel : null}
        {own?.hasExpired ? `${label} cancelled` : null}
      </span>
    </>
  );
}
