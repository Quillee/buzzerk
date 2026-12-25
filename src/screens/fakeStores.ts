import { vi } from 'vitest';
import { createStore } from 'zustand/vanilla';
import {
  DEFAULT_ROOM_SETTINGS,
  type Player,
  type PlayerId,
  type RoomBase,
  type RoomCode,
  type RoomState,
} from '../domain/types';
import type { HostState } from '../session/hostStore';
import type { PlayerState } from '../session/playerStore';

export const ROOM_CODE = 'ABCD' as RoomCode;

export function player(id: string, name: string, score = 0): Player {
  return { id: id as PlayerId, name, score, presence: 'connected' };
}

function roomBase(players: readonly Player[]): RoomBase {
  return {
    code: ROOM_CODE,
    settings: DEFAULT_ROOM_SETTINGS,
    players,
    started: true,
    opening: 1,
    barred: [],
    lastJudgment: null,
  };
}

export function idleRoom(players: readonly Player[] = []): RoomState {
  return { ...roomBase(players), started: false, opening: 0, phase: 'idle', interrupted: false };
}

export function armedRoom(
  players: readonly Player[],
  candidateIds: readonly string[] = [],
): RoomState {
  return {
    ...roomBase(players),
    phase: 'armed',
    armedAt: 0,
    candidates: candidateIds.map((id) => ({ playerId: id as PlayerId, correctedAt: 0 })),
  };
}

export function lockedRoom(players: readonly Player[], winnerId: string): RoomState {
  return { ...roomBase(players), phase: 'locked', winnerId: winnerId as PlayerId };
}

export function overRoom(players: readonly Player[]): RoomState {
  return {
    ...roomBase(players),
    phase: 'over',
    standings: players.map(({ id, name, score }) => ({ playerId: id, name, score })),
  };
}

type PlayerData = Pick<
  PlayerState,
  | 'status'
  | 'error'
  | 'joinError'
  | 'reason'
  | 'graceEndsAt'
  | 'playerId'
  | 'room'
  | 'pressedOpening'
>;

export function createFakePlayerStore(data: Partial<PlayerData> = {}) {
  const defaults: PlayerData = {
    status: 'idle',
    error: null,
    joinError: null,
    reason: null,
    graceEndsAt: null,
    playerId: null,
    room: null,
    pressedOpening: null,
  };
  return createStore<PlayerState>()(() => ({
    ...defaults,
    ...data,
    join: vi.fn(async () => undefined),
    buzz: vi.fn(),
    close: vi.fn(),
    leave: vi.fn(),
    retry: vi.fn(),
    offersFor: vi.fn(() => []),
    claimSeat: vi.fn(),
  }));
}

type HostData = Pick<HostState, 'status' | 'error' | 'persistence' | 'room'>;

export function createFakeHostStore(data: Partial<HostData> = {}) {
  const defaults: HostData = { status: 'open', error: null, persistence: 'off', room: idleRoom() };
  return createStore<HostState>()(() => ({
    ...defaults,
    ...data,
    arm: vi.fn(),
    judge: vi.fn(),
    undoJudgment: vi.fn(),
    editScore: vi.fn(),
    endQuestion: vi.fn(),
    endGame: vi.fn(),
    removePlayer: vi.fn(),
    startNewGame: vi.fn(),
    closeRoom: vi.fn(),
    close: vi.fn(),
  }));
}

export function awayPlayer(id: string, name: string, score = 0): Player {
  return { ...player(id, name, score), presence: 'away' };
}
