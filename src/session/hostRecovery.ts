import type { RoomCode } from '../domain/types';
import type { RoomLock } from '../recovery/ports';
import type { HostRoomLoadError, HostRoomSave, HostTabMarker } from '../recovery/savedSessions';

export type HostRecovery = {
  readonly rooms: HostRoomSave;
  readonly lock: RoomLock;
  readonly tab: HostTabMarker;
};

export type ResumeError = HostRoomLoadError | 'openElsewhere' | 'locksUnavailable';

export type HostStartPlan =
  | { readonly kind: 'newRoom' }
  | {
      readonly kind: 'resume';
      readonly code: RoomCode;
      readonly playerCount: number;
      // A plain refresh of the hosting tab resumes its own room without asking.
      readonly automatic: boolean;
    }
  | { readonly kind: 'openElsewhere'; readonly code: RoomCode }
  | {
      readonly kind: 'cannotResume';
      readonly reason: Exclude<ResumeError, 'none' | 'openElsewhere'>;
    };

// This tab's own room if it names one; otherwise the newest saved room not open in another tab.
export async function planHostStart(recovery: HostRecovery): Promise<HostStartPlan> {
  const listed = recovery.rooms.list();
  if (!listed.success) {
    return listed.error === 'none'
      ? { kind: 'newRoom' }
      : { kind: 'cannotResume', reason: listed.error };
  }
  const { rooms, problems } = listed.data;
  const first = rooms[0];
  if (first === undefined) {
    const reason = problems[0];
    return reason === undefined ? { kind: 'newRoom' } : { kind: 'cannotResume', reason };
  }

  const own = rooms.find((room) => room.state.code === recovery.tab.get());
  const candidates = own === undefined ? rooms : [own];
  for (const room of candidates) {
    const held = await recovery.lock.isHeld(room.state.code);
    if (!held.success) return { kind: 'cannotResume', reason: 'locksUnavailable' };
    if (held.data) continue;
    return {
      kind: 'resume',
      code: room.state.code,
      playerCount: room.state.players.length,
      automatic: own !== undefined,
    };
  }
  return { kind: 'openElsewhere', code: candidates[0]?.state.code ?? first.state.code };
}
