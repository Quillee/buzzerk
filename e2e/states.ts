import { expect, type Page } from '@playwright/test';
import type { HostMessage } from '../src/domain/protocol';
import {
  DEFAULT_ROOM_SETTINGS,
  MAX_SCORE,
  type Player,
  type PlayerId,
  type RoomBase,
  type RoomCode,
  type RoomState,
} from '../src/domain/types';
import type { HostPersistence } from '../src/session/hostStore';
import { DOUBLE_CLICK_SETTLED_MS } from './game';

export type Viewport = { readonly width: number; readonly height: number };
export type Role = 'player' | 'host shared display' | 'host private';
export type Rule = 'B1' | 'B2' | 'B3' | 'B4' | 'B5' | 'B6' | 'B7' | 'B8';
export type DesignState = {
  readonly name: string;
  readonly role: Role;
  readonly rules: readonly Rule[];
  readonly text: string;
  readonly viewport: Viewport;
  readonly view: string;
  readonly setup?: (page: Page) => Promise<void>;
};
type Phase = {
  readonly name: string;
  readonly text: string;
  readonly room: (players: readonly Player[]) => RoomState;
};
type Variant = {
  readonly name: string;
  readonly players: readonly Player[];
  readonly persistence: HostPersistence;
};

export const HOST: Viewport = { width: 1280, height: 720 };
export const PHONE: Viewport = { width: 390, height: 844 };
export const ROSTER_SIZE = 12;
const WIDE_NAME = 'W'.repeat(20);
const COMMON: readonly Rule[] = ['B2', 'B3', 'B4', 'B5'];
const PRIVATE: readonly Rule[] = [...COMMON, 'B6'];
const id = (value: string) => value as PlayerId;
const ADA = id('p1');
const NAMES = [
  'Ada',
  WIDE_NAME,
  ...Array.from(
    { length: ROSTER_SIZE - 2 },
    (_, index) => `Long player names ${String(index + 3).padStart(2, '0')}`,
  ),
];
const ROSTER: readonly Player[] = NAMES.map((name, index) => ({
  id: id(`p${index + 1}`),
  name,
  score: index,
  presence: 'connected',
}));
const AWAY_ROSTER: readonly Player[] = ROSTER.map((player, index) =>
  index === 2 ? { ...player, presence: 'away' } : player,
);

const AWAY_NAME = AWAY_ROSTER[2]?.name ?? '';

const roomOn = (players: readonly Player[]): RoomBase => ({
  code: 'WXYZ' as RoomCode,
  settings: DEFAULT_ROOM_SETTINGS,
  players,
  started: true,
  opening: 1,
  barred: [],
  lastJudgment: null,
});

export const ME = id('me');
export const RIVAL = id('ada');
export const PLAYERS: readonly Player[] = [
  { id: ME, name: 'Me', score: 2, presence: 'connected' },
  { id: RIVAL, name: 'Ada', score: 3, presence: 'connected' },
  { id: id('ben'), name: 'Ben', score: 1, presence: 'connected' },
];
export const BASE: RoomBase = roomOn(PLAYERS);

const PHASES: readonly Phase[] = [
  {
    name: 'lobby',
    text: 'Lobby is open',
    room: (players) => ({
      ...roomOn(players),
      started: false,
      opening: 0,
      phase: 'idle',
      interrupted: false,
    }),
  },
  {
    name: 'between questions',
    text: 'Nobody else can buzz',
    room: (players) => ({
      ...roomOn(players),
      phase: 'idle',
      interrupted: false,
      lastJudgment: { playerId: ADA, verdict: 'incorrect', points: 0 },
    }),
  },
  {
    name: 'armed',
    text: 'Buzzer is open',
    room: (players) => ({ ...roomOn(players), phase: 'armed', armedAt: 0, candidates: [] }),
  },
  {
    name: 'locked',
    text: 'buzzed first',
    room: (players) => ({ ...roomOn(players), phase: 'locked', winnerId: ADA }),
  },
  {
    name: 'game over',
    text: 'Game over',
    room: (players) => ({
      ...roomOn(players),
      phase: 'over',
      standings: players.map(({ id: playerId, name, score }) => ({ playerId, name, score })),
    }),
  },
];

const VARIANTS: readonly Variant[] = [
  { name: '12 players', players: ROSTER, persistence: 'off' },
  { name: '12 players, one away', players: AWAY_ROSTER, persistence: 'off' },
  { name: "12 players, can't be saved", players: ROSTER, persistence: 'failing' },
];

function phaseRoom(name: string, players: readonly Player[]): RoomState {
  const phase = PHASES.find((candidate) => candidate.name === name);
  if (phase === undefined) throw new Error(`No phase named ${name}`);
  return phase.room(players);
}

function showHostRoom(
  room: RoomState,
  persistence: HostPersistence,
): (page: Page) => Promise<void> {
  return async (page) => {
    await page.evaluate(
      ({ room: next, persistence: saved }) => {
        if (!window.showHostRoom || !window.showHostPersistence) {
          throw new Error('The gallery has no host hooks');
        }
        window.showHostRoom(next);
        window.showHostPersistence(saved);
      },
      { room, persistence },
    );
    if (persistence === 'failing') {
      await expect(page.getByText("can't be saved")).toBeVisible();
    }
  };
}

const HOST_GAME_STATES: readonly DesignState[] = PHASES.flatMap((phase) =>
  VARIANTS.map((variant): DesignState => ({
    name: `host ${phase.name}, ${variant.name}`,
    role: 'host shared display',
    rules: [...COMMON, 'B1', 'B7'],
    text: phase.text,
    viewport: HOST,
    view: 'host-game',
    setup: showHostRoom(phase.room(variant.players), variant.persistence),
  })),
);

const JOINT_WINNERS = ROSTER.map((player, index) => ({ ...player, score: index < 4 ? 5 : 0 }));
const JOINT_WINNERS_STATE: DesignState = {
  name: 'host game over, four joint winners',
  role: 'host shared display',
  rules: [...COMMON, 'B1', 'B7'],
  text: 'Game over',
  viewport: HOST,
  view: 'host-game',
  setup: showHostRoom(
    {
      ...roomOn(JOINT_WINNERS),
      phase: 'over',
      standings: JOINT_WINNERS.map(({ id: playerId, name, score }) => ({ playerId, name, score })),
    },
    'off',
  ),
};

const ENDING_STATE: DesignState = {
  name: 'host asks again to end the game',
  role: 'host shared display',
  rules: COMMON,
  text: 'Press again to end game',
  viewport: HOST,
  view: 'host-game',
  setup: askAgain(phaseRoom('between questions', ROSTER), 'End game'),
};

const REMOVING_STATE: DesignState = {
  name: 'host asks again to remove an away player',
  role: 'host shared display',
  rules: COMMON,
  text: `Remove ${AWAY_NAME}? This deletes their score.`,
  viewport: HOST,
  view: 'host-game',
  setup: askAgain(phaseRoom('between questions', AWAY_ROSTER), `Remove ${AWAY_NAME}`),
};

const CAPPED_ROSTER = ROSTER.map((player) =>
  player.id === ADA ? { ...player, score: MAX_SCORE } : player,
);
const CAPPED_STATE: DesignState = {
  name: 'host locked, winner at the score cap',
  role: 'host shared display',
  rules: [...COMMON, 'B1', 'B7'],
  text: `Scores stop at ${MAX_SCORE}. Choose a lower multiplier or edit the score.`,
  viewport: HOST,
  view: 'host-game',
  setup: showHostRoom({ ...roomOn(CAPPED_ROSTER), phase: 'locked', winnerId: ADA }, 'off'),
};

function askAgain(room: RoomState, control: string): (page: Page) => Promise<void> {
  const show = showHostRoom(room, 'off');
  return async (page) => {
    await show(page);
    await page.waitForTimeout(DOUBLE_CLICK_SETTLED_MS);
    await page.getByRole('button', { name: control }).click();
  };
}

const STATIC_STATES: readonly DesignState[] = [
  {
    name: 'landing',
    role: 'player',
    rules: COMMON,
    text: 'Buzzerk',
    viewport: PHONE,
    view: 'landing',
  },
  {
    name: 'join',
    role: 'player',
    rules: COMMON,
    text: 'Join a game',
    viewport: PHONE,
    view: 'join',
  },
  {
    name: 'join, room not found',
    role: 'player',
    rules: COMMON,
    text: 'No room with that code. Check the code and try again.',
    viewport: PHONE,
    view: 'join-error',
  },
  {
    name: 'join, saved seat offered',
    role: 'player',
    rules: COMMON,
    text: 'Rejoin as Ada?',
    viewport: PHONE,
    view: 'join-saved-seat',
  },
  {
    name: 'something went wrong',
    role: 'player',
    rules: COMMON,
    text: 'Something went wrong',
    viewport: PHONE,
    view: 'error-fallback',
  },
  {
    name: 'host start, resume',
    role: 'host private',
    rules: PRIVATE,
    text: 'Host a game',
    viewport: HOST,
    view: 'host-start',
  },
  {
    name: 'host start, open elsewhere',
    role: 'host private',
    rules: PRIVATE,
    text: 'Room WXYZ is open in another tab.',
    viewport: HOST,
    view: 'host-start-elsewhere',
  },
  {
    name: 'host start, unreadable room',
    role: 'host private',
    rules: PRIVATE,
    text: 'The saved room is older than 12 hours, so it cannot be resumed.',
    viewport: HOST,
    view: 'host-start-unreadable',
  },
  {
    name: 'host settings',
    role: 'host private',
    rules: PRIVATE,
    text: 'When an answer is wrong',
    viewport: HOST,
    view: 'host-settings',
  },
  {
    name: 'host recovering, timed out',
    role: 'host private',
    rules: PRIVATE,
    text: 'Room WXYZ is still not free.',
    viewport: HOST,
    view: 'host-recovering-timed-out',
  },
  {
    name: 'host recovering',
    role: 'host private',
    rules: COMMON,
    text: `Waiting for room WXYZ to come free. This can take a minute or two.`,
    viewport: HOST,
    view: 'host-recovering',
  },
  {
    name: 'host failed',
    role: 'host private',
    rules: PRIVATE,
    text: "Couldn't open a room.",
    viewport: HOST,
    view: 'host-failed',
  },
  {
    name: 'host closed',
    role: 'host private',
    rules: PRIVATE,
    text: 'Room closed',
    viewport: HOST,
    view: 'host-closed',
  },
  {
    name: 'host closed with standings',
    role: 'host shared display',
    rules: [...COMMON, 'B8'],
    text: 'Room closed',
    viewport: HOST,
    view: 'host-closed-over',
  },
  {
    name: 'reconnecting',
    role: 'player',
    rules: COMMON,
    text: 'Reconnecting',
    viewport: PHONE,
    view: 'reconnecting',
  },
  {
    name: 'reconnect notice over the buzzer',
    role: 'player',
    rules: COMMON,
    text: 'Host is away',
    viewport: PHONE,
    view: 'reconnect-notice',
  },
  {
    name: 'host gone',
    role: 'player',
    rules: COMMON,
    text: 'Host disconnected',
    viewport: PHONE,
    view: 'host-gone',
  },
  {
    name: 'host gone with standings',
    role: 'player',
    rules: COMMON,
    text: 'Host disconnected',
    viewport: PHONE,
    view: 'host-gone-over',
  },
  {
    name: 'room closed',
    role: 'player',
    rules: COMMON,
    text: 'Room closed',
    viewport: PHONE,
    view: 'room-closed',
  },
  {
    name: 'room closed with standings',
    role: 'player',
    rules: COMMON,
    text: 'Room closed',
    viewport: PHONE,
    view: 'room-closed-over',
  },
  {
    name: 'seat lost',
    role: 'player',
    rules: COMMON,
    text: 'Playing in another tab',
    viewport: PHONE,
    view: 'seat-lost',
  },
  {
    name: 'player game over',
    role: 'player',
    rules: COMMON,
    text: 'Game over',
    viewport: PHONE,
    view: 'game-over',
  },
  {
    name: 'player waiting',
    role: 'player',
    rules: COMMON,
    text: 'Waiting for the host',
    viewport: PHONE,
    view: 'waiting',
  },
  {
    name: 'player armed',
    role: 'player',
    rules: COMMON,
    text: 'Buzzer is open',
    viewport: PHONE,
    view: 'armed',
  },
  {
    name: 'player won',
    role: 'player',
    rules: COMMON,
    text: "You're up!",
    viewport: PHONE,
    view: 'won',
  },
  {
    name: 'player beaten',
    role: 'player',
    rules: COMMON,
    text: 'Ada buzzed first',
    viewport: PHONE,
    view: 'rival',
  },
  {
    name: 'player locked out',
    role: 'player',
    rules: COMMON,
    text: 'Locked out for this question',
    viewport: PHONE,
    view: 'locked-out',
  },
  {
    name: 'player late',
    role: 'player',
    rules: COMMON,
    text: "You're in from the next question",
    viewport: PHONE,
    view: 'late',
  },
];

export function stateNamed(name: string): DesignState {
  const found = DESIGN_STATES.find((state) => state.name === name);
  if (found === undefined) throw new Error(`No design state named ${name}`);
  return found;
}

export const DESIGN_STATES: readonly DesignState[] = [
  ...STATIC_STATES,
  ...HOST_GAME_STATES,
  JOINT_WINNERS_STATE,
  CAPPED_STATE,
  ENDING_STATE,
  REMOVING_STATE,
];
export async function openState(page: Page, state: DesignState): Promise<void> {
  await page.setViewportSize(state.viewport);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`harness/components.html?view=${state.view}`);
  await state.setup?.(page);
  await expect(
    page.getByText(state.text, { exact: true }).filter({ visible: true }).first(),
  ).toBeVisible();
  await expectBebasLoaded(page);
}

export async function openPlayerRoom(
  page: Page,
  viewport: Viewport,
  room: RoomState,
): Promise<void> {
  await page.setViewportSize(viewport);
  await page.goto('harness/player.html');
  await page.waitForFunction(() => window.fakeHost?.received.length === 1);
  await page.evaluate((sent) => window.fakeHost?.send(sent), {
    type: 'joinAccepted',
    playerId: id('me'),
  } satisfies HostMessage);
  await page.evaluate((sent) => window.fakeHost?.send(sent), {
    type: 'snapshot',
    state: room,
  } satisfies HostMessage);
}

// A Bebas Neue face that is not loaded would be measured with a fallback font.
export async function expectBebasLoaded(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts.ready);
  const inUse = await page.evaluate(() =>
    [...document.querySelectorAll('body *')].some((element) =>
      /^["']?Bebas Neue/.test(getComputedStyle(element).fontFamily),
    ),
  );
  if (!inUse) return;
  await expect
    .poll(() =>
      page.evaluate(() =>
        [...document.fonts].some(
          (face) => face.family.includes('Bebas Neue') && face.status === 'loaded',
        ),
      ),
    )
    .toBe(true);
}
