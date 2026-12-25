import { isPointsFor } from './judgment';
import { err, ok, type Result } from './result';
import { parseRoomCode } from './roomCode';
import { isToken } from './tokens';
import {
  MAX_NAME_LENGTH,
  MAX_PLAYERS,
  MAX_SCORE,
  REBUZZ_RULES,
  type Barred,
  type BuzzCandidate,
  type JoinError,
  type Judgment,
  type Player,
  type PlayerId,
  type RoomBase,
  type RoomCode,
  type RoomSettings,
  type Presence,
  type RoomState,
  type Standing,
} from './types';

export type PlayerMessage =
  | { readonly type: 'join'; readonly name: string }
  | { readonly type: 'syncPong'; readonly pingId: number; readonly clientAt: number }
  | { readonly type: 'buzz'; readonly clientAt: number; readonly opening: number }
  | { readonly type: 'rejoin'; readonly playerId: PlayerId }
  | { readonly type: 'rejoinProof'; readonly proof: string };

export type RejoinError = 'seatGone' | 'proofFailed';

export type HostMessage =
  | { readonly type: 'joinAccepted'; readonly playerId: PlayerId }
  | { readonly type: 'joinRejected'; readonly reason: JoinError }
  | { readonly type: 'syncPing'; readonly pingId: number }
  | { readonly type: 'snapshot'; readonly state: RoomState }
  | { readonly type: 'roomClosed' }
  | { readonly type: 'seatGranted'; readonly seatSecret: string }
  | { readonly type: 'rejoinChallenge'; readonly challenge: string }
  | { readonly type: 'rejoinRejected'; readonly reason: RejoinError }
  | { readonly type: 'seatReplaced' }
  | { readonly type: 'playerRemoved' };

type Parsed<T> = Result<T, 'invalidMessage'>;

const invalid = err<'invalidMessage'>('invalidMessage');
const JOIN_ERRORS: readonly JoinError[] = ['invalidName', 'nameTaken', 'roomFull'];

const REJOIN_ERRORS: readonly RejoinError[] = ['seatGone', 'proofFailed'];
const PRESENCES: readonly Presence[] = ['connected', 'away'];
const MAX_TOKEN_LENGTH = 1024;
const MAX_PLAYER_ID_LENGTH = 128;

const BAR_REASONS: readonly Barred['reason'][] = ['incorrect', 'joinedLate'];
const VERDICTS: readonly Judgment['verdict'][] = ['correct', 'incorrect'];

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isArray = (value: unknown): value is readonly unknown[] => Array.isArray(value);
const isString = (value: unknown): value is string => typeof value === 'string';
const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;
const isScore = (value: unknown): value is number => isCount(value) && value <= MAX_SCORE;
const isJoinError = (value: unknown): value is JoinError =>
  JOIN_ERRORS.some((reason) => reason === value);
const isRejoinError = (value: unknown): value is RejoinError =>
  REJOIN_ERRORS.some((reason) => reason === value);
const isPresence = (value: unknown): value is Presence =>
  PRESENCES.some((presence) => presence === value);
const isIdentifier = (value: unknown): value is string =>
  isString(value) && value.length > 0 && value.length <= MAX_TOKEN_LENGTH;
const isBarReason = (value: unknown): value is Barred['reason'] =>
  BAR_REASONS.some((reason) => reason === value);
const isVerdict = (value: unknown): value is Judgment['verdict'] =>
  VERDICTS.some((verdict) => verdict === value);

const isUnique = (ids: readonly PlayerId[]): boolean => new Set(ids).size === ids.length;

function parseList<T>(raw: unknown, parseItem: (item: unknown) => Parsed<T>): Parsed<readonly T[]> {
  if (!isArray(raw)) return invalid;
  const items: T[] = [];
  for (const element of raw) {
    const parsed = parseItem(element);
    if (!parsed.success) return parsed;
    items.push(parsed.data);
  }
  return ok(items);
}

function parsePlayer(raw: unknown): Parsed<Player> {
  if (!isRecord(raw) || !isString(raw.id) || !isString(raw.name)) return invalid;
  if (raw.id.length === 0 || raw.id.length > MAX_PLAYER_ID_LENGTH) return invalid;
  if (raw.name.length === 0 || raw.name.length > MAX_NAME_LENGTH) return invalid;
  if (!isScore(raw.score) || !isPresence(raw.presence)) return invalid;
  return ok({
    id: raw.id as PlayerId,
    name: raw.name,
    score: raw.score,
    presence: raw.presence,
  });
}

function parseBarred(raw: unknown): Parsed<Barred> {
  if (!isRecord(raw) || !isString(raw.playerId) || !isBarReason(raw.reason)) return invalid;
  return ok({ playerId: raw.playerId as PlayerId, reason: raw.reason });
}

function parseLastJudgment(raw: unknown): Parsed<Judgment | null> {
  if (raw === null) return ok(null);
  if (!isRecord(raw) || !isString(raw.playerId) || !isVerdict(raw.verdict)) return invalid;
  if (!isCount(raw.points) || !isPointsFor(raw.verdict, raw.points)) return invalid;
  return ok({
    playerId: raw.playerId as PlayerId,
    verdict: raw.verdict,
    points: raw.points,
  });
}

function parseStanding(raw: unknown): Parsed<Standing> {
  if (!isRecord(raw) || !isString(raw.playerId) || !isString(raw.name)) return invalid;
  if (!isScore(raw.score)) return invalid;
  return ok({ playerId: raw.playerId as PlayerId, name: raw.name, score: raw.score });
}

function parseCandidate(raw: unknown): Parsed<BuzzCandidate> {
  if (!isRecord(raw) || !isString(raw.playerId) || !isFiniteNumber(raw.correctedAt)) return invalid;
  return ok({ playerId: raw.playerId as PlayerId, correctedAt: raw.correctedAt });
}

function parseRoomCodeField(raw: unknown): Parsed<RoomCode> {
  if (!isString(raw)) return invalid;
  const parsed = parseRoomCode(raw);
  if (!parsed.success || parsed.data !== raw) return invalid;
  return ok(parsed.data);
}

function parseSettings(raw: unknown): Parsed<RoomSettings> {
  if (!isRecord(raw)) return invalid;
  const rule = REBUZZ_RULES.find((known) => known === raw.rebuzzRule);
  return rule === undefined ? invalid : ok({ rebuzzRule: rule });
}

function parseRoomBase(raw: Readonly<Record<string, unknown>>): Parsed<RoomBase> {
  if (typeof raw.started !== 'boolean' || !isCount(raw.opening)) return invalid;
  const code = parseRoomCodeField(raw.code);
  if (!code.success) return code;
  const settings = parseSettings(raw.settings);
  if (!settings.success) return settings;
  const players = parseList(raw.players, parsePlayer);
  if (!players.success) return players;
  const barred = parseList(raw.barred, parseBarred);
  if (!barred.success) return barred;
  const lastJudgment = parseLastJudgment(raw.lastJudgment);
  if (!lastJudgment.success) return lastJudgment;

  const playerIds = players.data.map((player) => player.id);
  if (players.data.length > MAX_PLAYERS || !isUnique(playerIds)) return invalid;
  if (!areDistinctMembers(barred.data, playerIds)) return invalid;
  if (lastJudgment.data !== null && !playerIds.includes(lastJudgment.data.playerId)) return invalid;

  return ok({
    code: code.data,
    settings: settings.data,
    players: players.data,
    started: raw.started,
    opening: raw.opening,
    barred: barred.data,
    lastJudgment: lastJudgment.data,
  });
}

function areDistinctMembers(
  entries: readonly { readonly playerId: PlayerId }[],
  playerIds: readonly PlayerId[],
): boolean {
  const ids = entries.map((entry) => entry.playerId);
  return isUnique(ids) && ids.every((id) => playerIds.includes(id));
}

export function parseRoomState(raw: unknown): Parsed<RoomState> {
  if (!isRecord(raw)) return invalid;
  const base = parseRoomBase(raw);
  if (!base.success) return base;
  const playerIds = base.data.players.map((player) => player.id);

  switch (raw.phase) {
    case 'idle':
      if (typeof raw.interrupted !== 'boolean') return invalid;
      return ok({ ...base.data, phase: 'idle', interrupted: raw.interrupted });
    case 'armed': {
      if (!isFiniteNumber(raw.armedAt)) return invalid;
      const candidates = parseList(raw.candidates, parseCandidate);
      if (!candidates.success) return candidates;
      if (!areDistinctMembers(candidates.data, playerIds)) return invalid;
      return ok({
        ...base.data,
        phase: 'armed',
        armedAt: raw.armedAt,
        candidates: candidates.data,
      });
    }
    case 'locked': {
      const winnerId = playerIds.find((id) => id === raw.winnerId);
      if (winnerId === undefined) return invalid;
      return ok({ ...base.data, phase: 'locked', winnerId });
    }
    case 'over': {
      const standings = parseList(raw.standings, parseStanding);
      if (!standings.success) return standings;
      // Players who left keep their standing, so these ids need not be present.
      if (!isUnique(standings.data.map((standing) => standing.playerId))) return invalid;
      return ok({ ...base.data, phase: 'over', standings: standings.data });
    }
    default:
      return invalid;
  }
}

export function parsePlayerMessage(raw: unknown): Parsed<PlayerMessage> {
  if (!isRecord(raw)) return invalid;
  switch (raw.type) {
    case 'join':
      return isString(raw.name) ? ok({ type: 'join', name: raw.name }) : invalid;
    case 'syncPong':
      return isFiniteNumber(raw.pingId) && isFiniteNumber(raw.clientAt)
        ? ok({ type: 'syncPong', pingId: raw.pingId, clientAt: raw.clientAt })
        : invalid;
    case 'buzz':
      return isFiniteNumber(raw.clientAt) && isCount(raw.opening)
        ? ok({ type: 'buzz', clientAt: raw.clientAt, opening: raw.opening })
        : invalid;
    case 'rejoin':
      return isIdentifier(raw.playerId)
        ? ok({ type: 'rejoin', playerId: raw.playerId as PlayerId })
        : invalid;
    case 'rejoinProof':
      return isToken(raw.proof) ? ok({ type: 'rejoinProof', proof: raw.proof }) : invalid;
    default:
      return invalid;
  }
}

export function parseHostMessage(raw: unknown): Parsed<HostMessage> {
  if (!isRecord(raw)) return invalid;
  switch (raw.type) {
    case 'joinAccepted':
      return isString(raw.playerId)
        ? ok({ type: 'joinAccepted', playerId: raw.playerId as PlayerId })
        : invalid;
    case 'joinRejected':
      return isJoinError(raw.reason) ? ok({ type: 'joinRejected', reason: raw.reason }) : invalid;
    case 'syncPing':
      return isFiniteNumber(raw.pingId) ? ok({ type: 'syncPing', pingId: raw.pingId }) : invalid;
    case 'snapshot': {
      const state = parseRoomState(raw.state);
      if (!state.success) return state;
      return ok({ type: 'snapshot', state: state.data });
    }
    case 'roomClosed':
      return ok({ type: 'roomClosed' });
    case 'seatGranted':
      return isToken(raw.seatSecret)
        ? ok({ type: 'seatGranted', seatSecret: raw.seatSecret })
        : invalid;
    case 'rejoinChallenge':
      return isToken(raw.challenge)
        ? ok({ type: 'rejoinChallenge', challenge: raw.challenge })
        : invalid;
    case 'rejoinRejected':
      return isRejoinError(raw.reason)
        ? ok({ type: 'rejoinRejected', reason: raw.reason })
        : invalid;
    case 'seatReplaced':
      return ok({ type: 'seatReplaced' });
    case 'playerRemoved':
      return ok({ type: 'playerRemoved' });
    default:
      return invalid;
  }
}
