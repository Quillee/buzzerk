export type PlayerId = string & { readonly __brand: 'PlayerId' };
export type PeerId = string & { readonly __brand: 'PeerId' };
export type RoomCode = string & { readonly __brand: 'RoomCode' };

export const MAX_PLAYERS = 12;
export const MAX_NAME_LENGTH = 20;
export const BUZZ_WINDOW_MS = 150;
export const POINTS_PER_CORRECT = 1;
export const MAX_SCORE = 9999;
export const MULTIPLIERS = [1, 2, 3] as const;

export type Multiplier = (typeof MULTIPLIERS)[number];

export const REBUZZ_RULES = ['lockOutAndReopen', 'wrongEndsQuestion'] as const;

export type RebuzzRule = (typeof REBUZZ_RULES)[number];
export type RoomSettings = { readonly rebuzzRule: RebuzzRule };

export const DEFAULT_ROOM_SETTINGS: RoomSettings = Object.freeze({
  rebuzzRule: 'lockOutAndReopen',
});

export type Presence = 'connected' | 'away';
export type Player = {
  readonly id: PlayerId;
  readonly name: string;
  readonly score: number;
  readonly presence: Presence;
};
export type Barred = {
  readonly playerId: PlayerId;
  readonly reason: 'incorrect' | 'joinedLate';
};
export type Judgment = {
  readonly playerId: PlayerId;
  readonly verdict: 'correct' | 'incorrect';
  readonly points: number;
};
export type Standing = {
  readonly playerId: PlayerId;
  readonly name: string;
  readonly score: number;
};
export type BuzzCandidate = { readonly playerId: PlayerId; readonly correctedAt: number };

export type RoomBase = {
  readonly code: RoomCode;
  readonly settings: RoomSettings;
  readonly players: readonly Player[];
  readonly started: boolean;
  readonly opening: number;
  // Only means something while armed or locked; afterwards it is kept for undo.
  readonly barred: readonly Barred[];
  readonly lastJudgment: Judgment | null;
};
export type RoomState =
  | (RoomBase & { readonly phase: 'idle'; readonly interrupted: boolean })
  | (RoomBase & {
      readonly phase: 'armed';
      readonly armedAt: number;
      readonly candidates: readonly BuzzCandidate[];
    })
  | (RoomBase & { readonly phase: 'locked'; readonly winnerId: PlayerId })
  | (RoomBase & { readonly phase: 'over'; readonly standings: readonly Standing[] });

export type RoomEvent =
  | { readonly type: 'playerJoined'; readonly player: Pick<Player, 'id' | 'name'> }
  | { readonly type: 'playerAway'; readonly playerId: PlayerId }
  | { readonly type: 'playerBack'; readonly playerId: PlayerId }
  | { readonly type: 'playerRemoved'; readonly playerId: PlayerId }
  | { readonly type: 'roomRestored' }
  | { readonly type: 'armed'; readonly at: number }
  | {
      readonly type: 'buzzReceived';
      readonly playerId: PlayerId;
      readonly correctedAt: number;
      readonly opening: number;
    }
  | { readonly type: 'buzzWindowClosed' }
  | {
      readonly type: 'judged';
      readonly opening: number;
      readonly verdict: 'correct';
      readonly multiplier: Multiplier;
      readonly at: number;
    }
  | {
      readonly type: 'judged';
      readonly opening: number;
      readonly verdict: 'incorrect';
      readonly multiplier?: undefined;
      readonly at: number;
    }
  | { readonly type: 'scoreEdited'; readonly playerId: PlayerId; readonly score: number }
  | { readonly type: 'judgmentUndone'; readonly opening: number }
  | { readonly type: 'questionEnded' }
  | { readonly type: 'gameEnded' }
  | { readonly type: 'newGameStarted' };

export type JoinError = 'invalidName' | 'nameTaken' | 'roomFull';
