import type { Transport } from '../domain/transport';
import type { ProofCrypto, SecureRandom } from '../recovery/ports';
import type { PlayerSeats } from '../recovery/savedSessions';
import type { Clock } from '../session/clock';
import type { HostRecovery } from '../session/hostRecovery';
import type { AppSound } from './sound';

export type Timers = {
  readonly setTimeout: (run: () => void, ms: number) => unknown;
  readonly clearTimeout: (handle: unknown) => void;
};

export type RecoveryOn = {
  readonly kind: 'on';
  readonly clock: Clock;
  readonly crypto: ProofCrypto;
  readonly random: SecureRandom;
  readonly timers: Timers;
  readonly seats: PlayerSeats;
  readonly host: HostRecovery;
};

// Off keeps the first version's behaviour: nothing is saved or resumed. It is for pages that
// cannot do recovery (insecure ones) and for tests that do not want it, never a default.
export type RecoveryOff = { readonly kind: 'off' };

export type AppRecovery = RecoveryOn | RecoveryOff;

export const RECOVERY_OFF: RecoveryOff = { kind: 'off' };

export type AppContext = {
  readonly transport: Transport;
  readonly recovery: AppRecovery;
  readonly sound: AppSound;
};
