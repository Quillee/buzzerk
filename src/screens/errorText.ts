import type { JoinError } from '../domain/types';
import type { TransportError } from '../domain/transport';

export const BROKER_UNREACHABLE_TEXT =
  "Can't reach the connection service. Check your internet and try again.";
const CONNECTION_FAILED_TEXT =
  "Couldn't connect to the host. Try again, or switch to the same Wi-Fi as the host.";

export function joinFailureText(reason: TransportError | JoinError | null): string | null {
  switch (reason) {
    case null:
      return null;
    case 'roomNotFound':
      return 'No room with that code. Check the code and try again.';
    case 'brokerUnreachable':
      return BROKER_UNREACHABLE_TEXT;
    case 'connectionFailed':
    case 'codeTaken':
      return CONNECTION_FAILED_TEXT;
    case 'invalidName':
      return 'Enter a name between 1 and 20 characters';
    case 'nameTaken':
      return 'That name is taken in this room';
    case 'roomFull':
      return 'This room is full';
    default: {
      const unreachable: never = reason;
      return unreachable;
    }
  }
}

export function hostFailureText(reason: TransportError | null): string {
  switch (reason) {
    case 'brokerUnreachable':
      return BROKER_UNREACHABLE_TEXT;
    case 'codeTaken':
      return 'That room code is in use.';
    case 'roomNotFound':
    case 'connectionFailed':
    case null:
      return "Couldn't open a room.";
    default: {
      const unreachable: never = reason;
      return unreachable;
    }
  }
}
