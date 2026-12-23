import type { Result } from './result';
import type { HostMessage, PlayerMessage } from './protocol';
import type { PeerId, RoomCode } from './types';

export type Unsubscribe = () => void;
export const LAST_MESSAGE_TIMEOUT_MS = 1_000;

export type TransportError =
  'roomNotFound' | 'codeTaken' | 'brokerUnreachable' | 'connectionFailed';
export type HostOptions = {
  // Lets the host return to a code the broker still holds for it; see tokens.ts for the format.
  readonly brokerToken?: string;
};
export type HostTransport = {
  readonly send: (peer: PeerId, message: HostMessage) => void;
  readonly disconnect: (peer: PeerId) => void;
  readonly broadcast: (message: HostMessage) => void;
  readonly onMessage: (handler: (peer: PeerId, message: PlayerMessage) => void) => Unsubscribe;
  // Fires before any message from that peer, and only once messages sent to it are delivered.
  readonly onPeerConnected: (handler: (peer: PeerId) => void) => Unsubscribe;
  readonly onPeerDisconnected: (handler: (peer: PeerId) => void) => Unsubscribe;
  // Ends every connection at once; messages still on their way may be lost.
  // Does nothing after closeAfter.
  readonly close: () => void;
  // Registers with the broker again, keeping every open connection. For after the page was
  // asleep or the broker link dropped, when the registration may be dead without anyone knowing.
  readonly reregister: () => Promise<Result<void, TransportError>>;
  // Stops all events and frees the code at once, then ends each connection when the message
  // has arrived, or after LAST_MESSAGE_TIMEOUT_MS.
  readonly closeAfter: (lastMessage: HostMessage) => void;
};
export type PlayerTransport = {
  readonly send: (message: PlayerMessage) => void;
  readonly onMessage: (handler: (message: HostMessage) => void) => Unsubscribe;
  readonly onDisconnected: (handler: () => void) => Unsubscribe;
  readonly close: () => void;
};
export type Transport = {
  readonly host: (
    code: RoomCode,
    options?: HostOptions,
  ) => Promise<Result<HostTransport, TransportError>>;
  readonly join: (code: RoomCode) => Promise<Result<PlayerTransport, TransportError>>;
};
