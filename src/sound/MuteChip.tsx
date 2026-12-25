import { useStore } from 'zustand';
import type { MuteStore } from './muteStore';

type MuteChipProps = { readonly mute: MuteStore };

export function MuteChip({ mute }: MuteChipProps) {
  const muted = useStore(mute, (state) => state.muted);
  const toggle = useStore(mute, (state) => state.toggle);
  return (
    <button
      type="button"
      className={muted ? 'mute-chip mute-chip--muted' : 'mute-chip'}
      onClick={toggle}
    >
      <svg className="mute-chip__icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d="M4 9h4l5-4v14l-5-4H4z" />
        {muted ? <path d="M16 9l5 6M21 9l-5 6" /> : <path d="M16 9.5a3.5 3.5 0 0 1 0 5" />}
      </svg>
      <span>{muted ? 'Sound off' : 'Sound on'}</span>
    </button>
  );
}
