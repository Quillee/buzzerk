import { useDeferredValue } from 'react';

const OPENING_TEXT = 'Opening room…';

// The region is mounted empty and the text arrives in a later render, so screen readers announce it.
export function OpeningStatus() {
  const text = useDeferredValue(OPENING_TEXT, '');
  return (
    <p role="status" className="status-text">
      {text}
    </p>
  );
}
