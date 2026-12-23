import type { TransportError } from '../domain/transport';

const TRANSPORT_ERRORS = new Map<string, TransportError>([
  ['unavailable-id', 'codeTaken'],
  ['peer-unavailable', 'roomNotFound'],
  ['network', 'brokerUnreachable'],
  ['server-error', 'brokerUnreachable'],
  ['socket-error', 'brokerUnreachable'],
  ['socket-closed', 'brokerUnreachable'],
  ['ssl-unavailable', 'brokerUnreachable'],
  ['invalid-key', 'brokerUnreachable'],
]);

export function toTransportError(type: string): TransportError {
  return TRANSPORT_ERRORS.get(type) ?? 'connectionFailed';
}
