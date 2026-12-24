import { useEffect, useRef, useState, type KeyboardEvent } from 'react';

type RemovePlayerControlProps = {
  readonly name: string;
  readonly onConfirm: () => void;
};

export function RemovePlayerControl({ name, onConfirm }: RemovePlayerControlProps) {
  const [asking, setAsking] = useState(false);
  const removeRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const wasAsking = useRef(false);

  useEffect(() => {
    if (asking) cancelRef.current?.focus();
    else if (wasAsking.current) removeRef.current?.focus();
    wasAsking.current = asking;
  }, [asking]);

  if (!asking) {
    return (
      <button
        ref={removeRef}
        type="button"
        className="button player-list__remove"
        aria-label={`Remove ${name}`}
        onClick={() => {
          setAsking(true);
        }}
      >
        Remove
      </button>
    );
  }

  function closeOnEscape(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    setAsking(false);
  }

  return (
    <div
      role="group"
      aria-label={`Remove ${name}?`}
      className="remove-ask"
      onKeyDown={closeOnEscape}
    >
      <span className="remove-ask__question">{`Remove ${name}? This deletes their score.`}</span>
      <button
        type="button"
        className="button"
        aria-label={`Yes, remove ${name}`}
        onClick={() => {
          setAsking(false);
          onConfirm();
        }}
      >
        Yes, remove
      </button>
      <button
        ref={cancelRef}
        type="button"
        className="button"
        aria-label={`Cancel removing ${name}`}
        onClick={() => {
          setAsking(false);
        }}
      >
        Cancel
      </button>
    </div>
  );
}
