import { expect, test, type Page } from '@playwright/test';
import {
  DEFAULT_ROOM_SETTINGS,
  type Player,
  type PlayerId,
  type RoomBase,
  type RoomCode,
  type RoomState,
} from '../src/domain/types';
import { DOUBLE_CLICK_SETTLED_MS } from './game';
import {
  DESIGN_STATES,
  HOST,
  openPlayerRoom,
  openState,
  PHONE,
  ROSTER_SIZE,
  stateNamed,
  type DesignState,
  type Rule,
  type Viewport,
} from './states';

const TEXT_MIN_PX = 16;
const SCORE_MIN_PX = 32;
const PRIVATE_BUTTON_MAX_PX = 480;
const TILT_DEG = -2;
const TILT_TOLERANCE_DEG = 0.1;
const ANGLE_EPSILON_DEG = 0.01;
const TILTED_SELECTOR = '.wordmark, .won-title, .host-game__name, .host-game__over';
const SHARED_TEXT_EXCEPTIONS: readonly string[] = ['.host-game__winners--many'];

async function sharedDisplayReport(page: Page) {
  return page.evaluate((exceptions) => {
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
}

async function checkSharedText(page: Page): Promise<void> {
  const report = await sharedDisplayReport(page);
  expect(report.texts.length, 'visible text found').toBeGreaterThan(0);
  expect(
    report.texts.filter((text) => text.size < TEXT_MIN_PX),
    `visible text under ${TEXT_MIN_PX} px`,
  ).toEqual([]);
  expect(
    report.scores.filter((score) => score.size < SCORE_MIN_PX),
    `scores under ${SCORE_MIN_PX} px`,
  ).toEqual([]);
}

async function checkRoomCodes(page: Page): Promise<void> {
  const report = await sharedDisplayReport(page);
  expect(report.roomCodes.length, 'room codes found').toBeGreaterThan(0);
  expect(
    report.roomCodes.filter((code) => code.size < SCORE_MIN_PX),
    `room code under ${SCORE_MIN_PX} px`,
  ).toEqual([]);
}

async function checkSharedDisplay(page: Page): Promise<void> {
  await checkSharedText(page);
  await checkRoomCodes(page);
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
  B8: (page) => checkSharedText(page),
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
      test(title, body);
    }
  }
});

const SMALL_PHONE: Viewport = { width: 320, height: 568 };
const PHONE_SIZES: readonly Viewport[] = [SMALL_PHONE, PHONE];
const DETAIL_MIN_PX = 16;
const CONFIRM_MIN_PX = 16;

const ME = 'me' as PlayerId;
const RIVAL = 'ada' as PlayerId;
const PLAYERS: readonly Player[] = [
  { id: ME, name: 'Me', score: 2, presence: 'connected' },
  { id: RIVAL, name: 'Ada', score: 3, presence: 'connected' },
];
const BASE: RoomBase = {
  code: 'WXYZ' as RoomCode,
  settings: DEFAULT_ROOM_SETTINGS,
  players: PLAYERS,
  started: true,
  opening: 1,
  barred: [],
  lastJudgment: null,
};

const DETAIL_ROOMS: readonly RoomState[] = [
  {
    ...BASE,
    phase: 'armed',
    armedAt: 0,
    candidates: [],
    barred: [{ playerId: ME, reason: 'incorrect' }],
    lastJudgment: { playerId: ME, verdict: 'incorrect', points: 0 },
  },
  {
    ...BASE,
    phase: 'locked',
    winnerId: RIVAL,
    barred: [{ playerId: ME, reason: 'joinedLate' }],
  },
];

test.describe('phone text and layout', () => {
  for (const viewport of PHONE_SIZES) {
    test(`the buzzer detail line is ${DETAIL_MIN_PX} px at ${viewport.width}x${viewport.height}`, async ({
      page,
    }) => {
      const sizes: number[] = [];
      for (const room of DETAIL_ROOMS) {
        await openPlayerRoom(page, viewport, room);
        const detail = page.locator('.buzzer-status__detail');
        await expect(detail).toBeVisible();
        sizes.push(
          ...(await detail.evaluateAll((elements) =>
            elements.map((element) => Number.parseFloat(getComputedStyle(element).fontSize)),
          )),
        );
      }
      expect(sizes.length, 'buzzer detail lines found').toBe(DETAIL_ROOMS.length);
      expect(
        sizes.filter((size) => size < DETAIL_MIN_PX),
        `buzzer detail lines under ${DETAIL_MIN_PX} px`,
      ).toEqual([]);
    });

    test(`the host confirm label is ${CONFIRM_MIN_PX} px at ${viewport.width}x${viewport.height}`, async ({
      page,
    }) => {
      await openState(page, {
        ...stateNamed('host between questions, 12 players'),
        viewport,
      });
      await page.waitForTimeout(DOUBLE_CLICK_SETTLED_MS);
      await page.getByRole('button', { name: 'End game' }).click();
      const confirm = page.locator('.host-controls .button--confirm');
      await expect(confirm).toHaveText('Press again to end game');
      const size = await confirm.evaluate((element) =>
        Number.parseFloat(getComputedStyle(element).fontSize),
      );
      expect(size, 'host confirm label size').toBeGreaterThanOrEqual(CONFIRM_MIN_PX);
    });
  }
});

test(`the rule line under the buzzer is on screen under the reconnect notice at ${SMALL_PHONE.width}x${SMALL_PHONE.height}`, async ({
  page,
}) => {
  await openState(page, {
    ...stateNamed('reconnect notice over the buzzer'),
    viewport: SMALL_PHONE,
  });
  const rule = await page.locator('main.screen--buzzer p.status-text').last().boundingBox();
  const notice = await page.locator('.reconnect-notice').boundingBox();
  expect(rule, 'rule line').not.toBeNull();
  expect(notice, 'reconnect notice').not.toBeNull();
  expect(rule?.y ?? 0, 'rule line top under the notice').toBeGreaterThanOrEqual(
    (notice?.y ?? 0) + (notice?.height ?? 0),
  );
  expect((rule?.y ?? 0) + (rule?.height ?? 0), 'rule line bottom on screen').toBeLessThanOrEqual(
    SMALL_PHONE.height,
  );
});
