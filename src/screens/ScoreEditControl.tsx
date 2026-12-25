import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { MAX_SCORE } from '../domain/types';
import { GuardedButton } from './GuardedButton';
import { pointsUnit } from './pointsText';
import { DOUBLE_CLICK_SETTLE_MS, type PressGuard } from './usePressGuard';

const WHOLE_SCORE = /^\d{1,4}$/;

type ScoreEditControlProps = {
  readonly name: string;
  readonly score: number;
  readonly guard: PressGuard;
  readonly onConfirm: (score: number) => void;
};

export function parseScoreInput(text: string): number | null {
  if (!WHOLE_SCORE.test(text)) return null;
  const score = Number(text);
  return score <= MAX_SCORE ? score : null;
}

export function ScoreEditControl({ name, score, guard, onConfirm }: ScoreEditControlProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const [isRefused, setIsRefused] = useState(false);
  const openRef = useRef<HTMLButtonElement>(null);
  const fieldRef = useRef<HTMLInputElement>(null);
  const wasEditing = useRef(false);
  const hintId = useId();
  const isEditing = draft !== null;

  useEffect(() => {
    if (isEditing) fieldRef.current?.focus();
    else if (wasEditing.current) openRef.current?.focus();
    wasEditing.current = isEditing;
  }, [isEditing]);

  if (draft === null) {
    return (
      <button
        ref={openRef}
        type="button"
        className="standings__score standings__score--edit"
        aria-label={`Edit ${name}'s score`}
        onClick={() => {
          guard.restart();
          setIsRefused(false);
          setDraft(String(score));
        }}
      >
        {score}
        <span className="visually-hidden">{` ${pointsUnit(score)}`}</span>
      </button>
    );
  }

  function confirm() {
    const next = parseScoreInput(draft ?? '');
    if (next === null) {
      setIsRefused(true);
      return;
    }
    setDraft(null);
    onConfirm(next);
  }

  function closeOnEscape(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    setDraft(null);
  }

  return (
    <div
      role="group"
      aria-label={`Edit ${name}'s score`}
      className="remove-ask score-edit"
      onKeyDown={closeOnEscape}
    >
      <input
        ref={fieldRef}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        className="score-edit__field"
        aria-label={`${name}'s score`}
        aria-describedby={hintId}
        aria-invalid={isRefused}
        value={draft}
        onChange={(event) => {
          setIsRefused(false);
          setDraft(event.target.value);
        }}
      />
      <span id={hintId} className="remove-ask__question">
        This cannot be undone. Set the old score again to put it back.
      </span>
      {isRefused ? (
        <span role="alert" className="score-edit__error">
          {`Enter a whole number from 0 to ${MAX_SCORE}.`}
        </span>
      ) : null}
      <GuardedButton
        guard={guard}
        className="score-edit__confirm"
        settleMs={DOUBLE_CLICK_SETTLE_MS}
        onPress={confirm}
      >
        <span aria-hidden="true">Set score</span>
        <span className="visually-hidden">{`Set ${name}'s score`}</span>
      </GuardedButton>
      <button
        type="button"
        className="button"
        aria-label={`Cancel editing ${name}'s score`}
        onClick={() => {
          setDraft(null);
        }}
      >
        Cancel
      </button>
    </div>
  );
}
