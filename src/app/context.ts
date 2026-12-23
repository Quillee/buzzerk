import type { Transport } from '../domain/transport';

export type AppContext = {
  readonly transport: Transport;
};
