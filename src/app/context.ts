import type { Transport } from '../domain/transport';
import type { ProofCrypto, SecureRandom } from '../recovery/ports';
import type { PlayerSeats } from '../recovery/savedSessions';
import type { Clock } from '../session/clock';
import type { HostRecovery } from '../session/hostRecovery';

export type Timers = {
  readonly setTimeout: (run: () => void, ms: number) => unknown;
  readonly clearTimeout: (handle: unknown) => void;
};

export type AppRecovery = {
  readonly clock: Clock;
  readonly crypto: ProofCrypto;
  readonly random: SecureRandom;
  readonly timers: Timers;
  // Without them (an insecure page) players can only join as new and a room cannot be resumed.
  readonly seats?: PlayerSeats | undefined;
  readonly host?: HostRecovery | undefined;
};

export type AppContext = {
  readonly transport: Transport;
  // Without it the app keeps the first version's behaviour: nothing is saved or resumed.
  readonly recovery?: AppRecovery | undefined;
};
