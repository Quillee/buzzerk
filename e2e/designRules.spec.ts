import { expect, test, type Page } from '@playwright/test';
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

type Viewport = { readonly width: number; readonly height: number };
type Role = 'player' | 'host shared display' | 'host private';
type Rule = 'B1' | 'B2' | 'B3' | 'B4' | 'B5' | 'B6' | 'B7';
type DesignState = {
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

const HOST: Viewport = { width: 1280, height: 720 };
const PHONE: Viewport = { width: 390, height: 844 };
const TEXT_MIN_PX = 16;
const SCORE_MIN_PX = 32;
const PRIVATE_BUTTON_MAX_PX = 480;
const TILT_DEG = -2;
const TILT_TOLERANCE_DEG = 0.1;
const ANGLE_EPSILON_DEG = 0.01;
const ROSTER_SIZE = 12;
const WIDE_NAME = 'W'.repeat(20);
const TILTED_SELECTOR = '.wordmark, .won-title, .host-game__name, .host-game__over';
const SHARED_TEXT_EXCEPTIONS: readonly string[] = ['.host-game__winners--many'];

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

const roomOn = (players: readonly Player[]): RoomBase => ({
  code: 'WXYZ' as RoomCode,
  settings: DEFAULT_ROOM_SETTINGS,
  players,
  started: true,
  opening: 1,
  barred: [],
  lastJudgment: null,
});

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
    role: 'host private',
    rules: PRIVATE,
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

const DESIGN_STATES: readonly DesignState[] = [
  ...STATIC_STATES,
  ...HOST_GAME_STATES,
  JOINT_WINNERS_STATE,
  CAPPED_STATE,
];

// Each entry is a known failure: the test is written with test.fail and the finding id.
const KNOWN_FAILURES: Readonly<Record<string, string>> = {
  'B2 landing': 'A5',
  'B2 join': 'A5',
  'B2 host start, resume': 'A5',
  'B2 host start, open elsewhere': 'A5',
  'B2 host start, unreadable room': 'A5',
  'B2 host settings': 'A5',
  'B2 host recovering, timed out': 'A5',
  'B2 host closed': 'A5',
  'B2 host closed with standings': 'A5',
  'B2 reconnecting': 'A5',
  'B2 host gone': 'A5',
  'B2 host gone with standings': 'A5',
  'B2 room closed': 'A5',
  'B2 room closed with standings': 'A5',
  'B2 seat lost': 'A5',
  'B2 player game over': 'A5',
  'B2 player won': 'A5',
  'B2 host between questions, 12 players': 'A5',
  'B2 host between questions, 12 players, one away': 'A5',
  "B2 host between questions, 12 players, can't be saved": 'A5',
  'B2 host locked, 12 players': 'A5',
  'B2 host locked, 12 players, one away': 'A5',
  "B2 host locked, 12 players, can't be saved": 'A5',
  'B2 host game over, 12 players': 'A5',
  'B2 host game over, 12 players, one away': 'A5',
  "B2 host game over, 12 players, can't be saved": 'A5',
  'B2 host game over, four joint winners': 'A5',
  'B2 host locked, winner at the score cap': 'A5',
  'B6 host start, resume': 'A4',
  'B6 host start, open elsewhere': 'A4',
  'B6 host start, unreadable room': 'A4',
  'B6 host recovering, timed out': 'A4',
  'B6 host failed': 'A4',
  'B6 host closed': 'A4',
  'B6 host closed with standings': 'A4',
  'B3 room closed': 'A2',
  'B3 room closed with standings': 'A2',
  'B7 host lobby, 12 players, one away': 'N1',
  'B7 host between questions, 12 players, one away': 'N1',
  'B7 host armed, 12 players, one away': 'N1',
  'B7 host locked, 12 players, one away': 'N1',
  'B7 host locked, winner at the score cap': 'N1',
  "B7 host lobby, 12 players, can't be saved": 'N1',
  "B7 host between questions, 12 players, can't be saved": 'N1',
  "B7 host armed, 12 players, can't be saved": 'N1',
  "B7 host locked, 12 players, can't be saved": 'N1',
  "B7 host game over, 12 players, can't be saved": 'N1',
};

async function openState(page: Page, state: DesignState): Promise<void> {
  await page.setViewportSize(state.viewport);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`harness/components.html?view=${state.view}`);
  await state.setup?.(page);
  await expect(
    page.getByText(state.text, { exact: true }).filter({ visible: true }).first(),
  ).toBeVisible();
  await expectBebasLoaded(page);
}

// A Bebas Neue face that is not loaded would be measured with a fallback font.
async function expectBebasLoaded(page: Page): Promise<void> {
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

async function checkSharedDisplay(page: Page): Promise<void> {
  const report = await page.evaluate((exceptions) => {
    const visible = (element: Element): boolean => {
      const box = element.getBoundingClientRect();
      return (
        box.width > 0 &&
        box.height > 0 &&
        getComputedStyle(element).visibility !== 'hidden' &&
        element.closest('.visually-hidden') === null
      );
    };
    const ownText = (element: Element): string =>
      [...element.childNodes]
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => node.textContent ?? '')
        .join('')
        .trim();
    const describe = (element: Element) => ({
      label: `${element.tagName.toLowerCase()}.${element.getAttribute('class') ?? ''} "${ownText(element)}"`,
      size: Number.parseFloat(getComputedStyle(element).fontSize),
    });
    const visibleElements = [...document.querySelectorAll('body *')].filter(visible);
    const texts = visibleElements
      .filter((element) => ownText(element) !== '')
      .filter((element) => !exceptions.some((selector) => element.closest(selector) !== null))
      .map(describe);
    const roomCodes = [...document.querySelectorAll('.room-code')].filter(visible).map(describe);
    const scores = [...document.querySelectorAll('.standings__score')]
      .filter(visible)
      .map(describe);
    return { texts, roomCodes, scores };
  }, SHARED_TEXT_EXCEPTIONS);
  expect(report.texts.length, 'visible text found').toBeGreaterThan(0);
  expect(
    report.texts.filter((text) => text.size < TEXT_MIN_PX),
    `visible text under ${TEXT_MIN_PX} px`,
  ).toEqual([]);
  expect(report.roomCodes.length, 'room codes found').toBeGreaterThan(0);
  expect(
    report.roomCodes.filter((code) => code.size < SCORE_MIN_PX),
    `room code under ${SCORE_MIN_PX} px`,
  ).toEqual([]);
  expect(
    report.scores.filter((score) => score.size < SCORE_MIN_PX),
    `scores under ${SCORE_MIN_PX} px`,
  ).toEqual([]);
}

async function checkBebasWeight(page: Page): Promise<void> {
  const report = await page.evaluate(() => {
    const visible = (element: Element): boolean => {
      const box = element.getBoundingClientRect();
      return (
        box.width > 0 &&
        box.height > 0 &&
        getComputedStyle(element).visibility !== 'hidden' &&
        element.closest('.visually-hidden') === null
      );
    };
    const elements = [...document.querySelectorAll('body *')].filter(visible);
    const bebas = elements.filter((element) =>
      /^["']?Bebas Neue/.test(getComputedStyle(element).fontFamily),
    );
    return {
      inspected: elements.length,
      bebas: bebas.length,
      heavy: bebas
        .map((element) => ({
          label: `${element.tagName.toLowerCase()}.${element.getAttribute('class') ?? ''}`,
          weight: getComputedStyle(element).fontWeight,
        }))
        .filter((item) => item.weight !== '400'),
    };
  });
  expect(report.inspected, 'visible elements').toBeGreaterThan(0);
  expect(report.heavy, 'Bebas Neue elements not at weight 400').toEqual([]);
}

async function checkOnePrimary(page: Page): Promise<void> {
  const counts = await page.evaluate(() => {
    const visible = (element: Element): boolean => {
      const box = element.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && getComputedStyle(element).visibility !== 'hidden';
    };
    return [...document.querySelectorAll('main')]
      .filter(visible)
      .map((main) => [...main.querySelectorAll('.button--primary')].filter(visible).length);
  });
  expect(counts.length, 'visible main elements').toBeGreaterThan(0);
  expect(Math.max(...counts), 'primary buttons in the busiest main').toBeLessThanOrEqual(1);
}

async function checkTilt(page: Page): Promise<void> {
  const report = await page.evaluate(
    ({ allowed, epsilon }) => {
      const visible = (element: Element): boolean => {
        const box = element.getBoundingClientRect();
        return (
          box.width > 0 &&
          box.height > 0 &&
          getComputedStyle(element).visibility !== 'hidden' &&
          element.closest('.visually-hidden') === null
        );
      };
      const elements = [...document.querySelectorAll('body *')].filter(visible);
      const rotated = elements.flatMap((element) => {
        const transform = getComputedStyle(element).transform;
        if (transform === 'none') return [];
        const matrix = new DOMMatrix(transform);
        const angle = (Math.atan2(matrix.b, matrix.a) * 180) / Math.PI;
        if (Math.abs(angle) <= epsilon) return [];
        const text = element.textContent?.trim() ?? '';
        const isGameOver = element.classList.contains('tilt') && text === 'Game over';
        return [
          {
            label: `${element.tagName.toLowerCase()}.${element.getAttribute('class') ?? ''} "${text}"`,
            angle,
            allowed: element.matches(allowed) || isGameOver,
          },
        ];
      });
      return { inspected: elements.length, rotated };
    },
    { allowed: TILTED_SELECTOR, epsilon: ANGLE_EPSILON_DEG },
  );
  expect(report.inspected, 'visible elements').toBeGreaterThan(0);
  expect(
    report.rotated.filter((item) => !item.allowed),
    'rotated elements that are not a hero element',
  ).toEqual([]);
  expect(
    report.rotated.filter((item) => Math.abs(item.angle - TILT_DEG) > TILT_TOLERANCE_DEG),
    `rotation other than ${TILT_DEG} degrees`,
  ).toEqual([]);
}

async function checkNoMotion(page: Page, state: DesignState): Promise<void> {
  const running = await page.evaluate(() =>
    document
      .getAnimations()
      .map((animation) =>
        animation instanceof CSSAnimation ? animation.animationName : animation.constructor.name,
      ),
  );
  expect(running, 'running animations under reduced motion').toEqual([]);
  await expect(
    page.getByText(state.text, { exact: true }).filter({ visible: true }).first(),
  ).toBeVisible();
}

async function checkPrivateButtons(page: Page): Promise<void> {
  const buttons = await page.evaluate(() => {
    const visible = (element: Element): boolean => {
      const box = element.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && getComputedStyle(element).visibility !== 'hidden';
    };
    return [...document.querySelectorAll('button')].filter(visible).map((button) => ({
      label: button.textContent?.trim() ?? '',
      width: button.getBoundingClientRect().width,
    }));
  });
  expect(buttons.length, 'visible buttons').toBeGreaterThan(0);
  expect(
    buttons.filter((button) => button.width > PRIVATE_BUTTON_MAX_PX),
    `buttons wider than ${PRIVATE_BUTTON_MAX_PX} px`,
  ).toEqual([]);
}

async function checkFitsWithoutScroll(page: Page): Promise<void> {
  await expect(page.locator('.room-code')).toBeVisible();
  const size = await page.evaluate(() => ({
    width: document.documentElement.scrollWidth,
    height: document.documentElement.scrollHeight,
    rows: document.querySelectorAll('.standings__row, .player-list__item').length,
  }));
  expect(size.rows, 'player rows shown').toBe(ROSTER_SIZE);
  expect(size.height, 'page height at 1280x720').toBeLessThanOrEqual(HOST.height);
  expect(size.width, 'page width at 1280x720').toBeLessThanOrEqual(HOST.width);
}

const CHECKS: Readonly<Record<Rule, (page: Page, state: DesignState) => Promise<void>>> = {
  B1: (page) => checkSharedDisplay(page),
  B2: (page) => checkBebasWeight(page),
  B3: (page) => checkOnePrimary(page),
  B4: (page) => checkTilt(page),
  B5: (page, state) => checkNoMotion(page, state),
  B6: (page) => checkPrivateButtons(page),
  B7: (page) => checkFitsWithoutScroll(page),
};

test.describe('design rules', () => {
  for (const state of DESIGN_STATES) {
    for (const rule of state.rules) {
      const title = `${rule} [${state.role}] ${state.name}`;
      const body = async ({ page }: { page: Page }) => {
        await openState(page, state);
        await CHECKS[rule](page, state);
      };
      const finding = KNOWN_FAILURES[`${rule} ${state.name}`];
      if (finding === undefined) {
        test(title, body);
      } else {
        test.fail(`${title} (${finding})`, body);
      }
    }
  }
});
