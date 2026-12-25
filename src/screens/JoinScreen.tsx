import { useId, useMemo, useState, type FormEvent } from 'react';
import { useStore } from 'zustand';
import { parseRoomCode } from '../domain/roomCode';
import type { TransportError } from '../domain/transport';
import { MAX_NAME_LENGTH, type JoinError } from '../domain/types';
import type { PlayerStore } from '../session/playerStore';
import { joinFailureText } from './errorText';
import { ScreenHeading } from './ScreenHeading';
import { SeatOffers } from './SeatOffers';

const CODE_FORMAT_TEXT = 'Enter the 4 character code shown on the host screen';

type Field = 'code' | 'name';

function fieldOf(reason: TransportError | JoinError | null): Field | null {
  if (reason === 'roomNotFound') return 'code';
  if (reason === 'invalidName' || reason === 'nameTaken') return 'name';
  return null;
}

type JoinScreenProps = {
  readonly store: PlayerStore;
  readonly initialCode?: string | undefined;
};

export function JoinScreen({ store, initialCode = '' }: JoinScreenProps) {
  const status = useStore(store, (state) => state.status);
  const error = useStore(store, (state) => state.error);
  const joinError = useStore(store, (state) => state.joinError);
  const join = useStore(store, (state) => state.join);
  const offersFor = useStore(store, (state) => state.offersFor);
  const claimSeat = useStore(store, (state) => state.claimSeat);
  const [code, setCode] = useState(initialCode);
  const [name, setName] = useState('');
  const [localError, setLocalError] = useState<'codeFormat' | 'invalidName' | null>(null);
  const typedCode = parseRoomCode(code);
  const offerCode = typedCode.success ? typedCode.data : null;
  const offers = useMemo(
    () => (offerCode === null || status === 'connecting' ? [] : offersFor(offerCode)),
    [offerCode, offersFor, status],
  );
  const codeId = useId();
  const nameId = useId();
  const errorId = useId();
  const connecting = status === 'connecting';
  const reason = localError === 'invalidName' ? localError : (error ?? joinError);
  const codeFormatInvalid = localError === 'codeFormat';
  const message = codeFormatInvalid ? CODE_FORMAT_TEXT : joinFailureText(reason);
  const invalidField = codeFormatInvalid ? 'code' : fieldOf(reason);

  function errorProps(field: Field) {
    if (invalidField !== field) return {};
    return { 'aria-invalid': true, 'aria-describedby': errorId };
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (connecting) return;
    const parsed = parseRoomCode(code);
    if (!parsed.success) {
      setLocalError('codeFormat');
      return;
    }
    if (name.trim() === '') {
      setLocalError('invalidName');
      return;
    }
    setLocalError(null);
    void join(parsed.data, name);
  }

  return (
    <main className="screen">
      <ScreenHeading page="Join a game" className="display">
        Join a game
      </ScreenHeading>
      <form className="stack" onSubmit={handleSubmit}>
        <div className="field">
          <label htmlFor={codeId}>Room code</label>
          <input
            id={codeId}
            className="input"
            type="text"
            value={code}
            onChange={(event) => setCode(event.target.value)}
            autoCapitalize="characters"
            autoComplete="off"
            autoCorrect="off"
            maxLength={4}
            spellCheck={false}
            {...errorProps('code')}
          />
        </div>
        <div className="field">
          <label htmlFor={nameId}>Your name</label>
          <input
            id={nameId}
            className="input"
            type="text"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={MAX_NAME_LENGTH}
            {...errorProps('name')}
          />
        </div>
        {message === null ? null : (
          <p id={errorId} role="alert" className="notice notice--error">
            {message}
          </p>
        )}
        <span role="status" className="visually-hidden">
          {connecting ? 'Joining…' : null}
        </span>
        <button type="submit" className="button button--primary" aria-disabled={connecting}>
          {connecting ? 'Joining…' : 'Join room'}
        </button>
      </form>
      {offerCode === null ? null : (
        <SeatOffers code={offerCode} offers={offers} claimSeat={claimSeat} />
      )}
    </main>
  );
}
