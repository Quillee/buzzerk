import { err, ok, type Result } from '../domain/result';
import type { RoomCode } from '../domain/types';
import type { RoomLock } from '../recovery/ports';
import { checkRestorableRoom } from '../recovery/restorableRoom';
import type { HostRoomData, HostRoomSave, LoadError, TabMarker } from '../recovery/savedSessions';

export type HostRecovery = {
  readonly rooms: HostRoomSave;
  readonly lock: RoomLock;
  readonly tab: TabMarker;
};

export type LoadRoomError = LoadError | 'invalidRoom';
export type ResumeError = LoadRoomError | 'openElsewhere' | 'locksUnavailable';

export type HostStartPlan =
  | { readonly kind: 'newRoom' }
  | {
      readonly kind: 'resume';
      readonly code: RoomCode;
      readonly playerCount: number;
      // A plain refresh of the hosting tab resumes without asking.
      readonly automatic: boolean;
    }
  | { readonly kind: 'openElsewhere'; readonly code: RoomCode }
  | {
      readonly kind: 'cannotResume';
      readonly reason: Exclude<ResumeError, 'none' | 'openElsewhere'>;
    };

// A save the rules cannot produce is as useless as a damaged one, so it is discarded too.
export function loadResumableRoom(rooms: HostRoomSave): Result<HostRoomData, LoadRoomError> {
  const loaded = rooms.load();
  if (!loaded.success) return loaded;
  if (!checkRestorableRoom(loaded.data.state).success) {
    rooms.clear();
    return err('invalidRoom');
  }
  return ok(loaded.data);
}

export async function planHostStart(recovery: HostRecovery): Promise<HostStartPlan> {
  const loaded = loadResumableRoom(recovery.rooms);
  if (!loaded.success) {
    return loaded.error === 'none'
      ? { kind: 'newRoom' }
      : { kind: 'cannotResume', reason: loaded.error };
  }
  const { state } = loaded.data;
  const held = await recovery.lock.isHeld(state.code);
  if (!held.success) return { kind: 'cannotResume', reason: 'locksUnavailable' };
  if (held.data) return { kind: 'openElsewhere', code: state.code };
  return {
    kind: 'resume',
    code: state.code,
    playerCount: state.players.length,
    automatic: recovery.tab.isSet(),
  };
}
