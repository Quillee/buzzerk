import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { HostMessage } from '../src/domain/protocol';
import { textBox } from './helpers';
import {
  DEFAULT_ROOM_SETTINGS,
  type Barred,
  type Judgment,
  type Player,
  type PlayerId,
  type RoomBase,
  type RoomCode,
  MAX_SCORE,
  type RoomState,
} from '../src/domain/types';

const SHOTS_DIR = process.env.SHOTS_DIR;
const PHONE = { width: 390, height: 844 };
const VIEWPORTS = [PHONE, { width: 320, height: 568 }, { width: 844, height: 390 }];
const WIDE_NAME = 'W'.repeat(20);
const SEAT_SECRET = 'a'.repeat(43);
const SEAT_CHALLENGE = 'b'.repeat(43);

const id = (value: string) => value as PlayerId;
const ME = id('me');
const RIVAL = id('p2');

const PLAYERS: readonly Player[] = [
  { id: ME, name: 'Me', score: 2, presence: 'connected' },
  { id: RIVAL, name: WIDE_NAME, score: 3, presence: 'connected' },
  ...Array.from({ length: 10 }, (_, index) => ({
    id: id(`p${index + 3}`),
    name: `Long player names ${String(index + 3).padStart(2, '0')}`,
    score: 1,
    presence: 'connected' as const,
  })),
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

const armed = (extra: Partial<RoomBase> = {}): RoomState => ({
  ...BASE,
  ...extra,
  phase: 'armed',
  armedAt: 0,
  candidates: [],
});
const locked = (winnerId: PlayerId, extra: Partial<RoomBase> = {}): RoomState => ({
  ...BASE,
  ...extra,
  phase: 'locked',
  winnerId,
});
const idle = (extra: Partial<RoomBase> = {}): RoomState => ({
  ...BASE,
  ...extra,
  phase: 'idle',
  interrupted: false,
});
const over: RoomState = {
  ...BASE,
  phase: 'over',
  standings: PLAYERS.map(({ id: playerId, name, score }) => ({ playerId, name, score })),
};

const bar = (playerId: PlayerId, reason: Barred['reason']): Barred => ({ playerId, reason });
const wrong = (playerId: PlayerId): Judgment => ({ playerId, verdict: 'incorrect', points: 0 });

// Longest wording of each state that has a buzzer, in an order a game could produce.
const BUZZER_STATES: readonly (readonly [string, RoomState, string])[] = [
  ['lobby', idle({ started: false, opening: 0 }), 'Waiting for the host'],
  ['armed', armed(), 'Buzzer is open'],
  ['won', locked(ME), "You're up!"],
  ['rival', locked(RIVAL), `${WIDE_NAME} buzzed first`],
  [
    'reopened',
    armed({ opening: 2, barred: [bar(RIVAL, 'incorrect')], lastJudgment: wrong(RIVAL) }),
    `${WIDE_NAME} answered incorrectly`,
  ],
  [
    'locked-out',
    armed({ barred: [bar(ME, 'incorrect')], lastJudgment: wrong(ME) }),
    'Your answer was wrong',
  ],
  [
    'locked-out-rival',
    locked(RIVAL, { barred: [bar(ME, 'incorrect')] }),
    'Locked out for this question',
  ],
  ['late', locked(RIVAL, { barred: [bar(ME, 'joinedLate')] }), "You're in from the next question"],
  [
    'between-right',
    idle({ lastJudgment: { playerId: RIVAL, verdict: 'correct', points: 1 } }),
    `${WIDE_NAME} answered correctly: +1 point`,
  ],
  ['between-nobody', idle({ lastJudgment: wrong(ME) }), 'Nobody got it'],
  ['between-ended', idle(), 'Question ended'],
];

async function send(page: Page, message: HostMessage): Promise<void> {
  await page.evaluate((sent) => window.fakeHost?.send(sent), message);
}

const show = (page: Page, state: RoomState) => send(page, { type: 'snapshot', state });

async function open(page: Page): Promise<void> {
  await page.goto('harness/player.html');
  await page.waitForFunction(() => window.fakeHost?.received.length === 1);
  await send(page, { type: 'joinAccepted', playerId: ME });
  await page.evaluate(() => document.fonts.ready);
}

const buzzer = (page: Page) => page.getByRole('button', { name: 'Buzz' });

async function box(locator: Locator) {
  const result = await locator.boundingBox();
  if (result === null) throw new Error('Expected the element to have a bounding box');
  return result;
}

function expectSameBox(
  actual: { x: number; y: number; width: number; height: number },
  expected: { x: number; y: number; width: number; height: number },
  label: string,
): void {
  for (const key of ['x', 'y', 'width', 'height'] as const) {
    expect(Math.abs(actual[key] - expected[key]), `${label} ${key}`).toBeLessThanOrEqual(1);
  }
}

async function expectNoPageScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => {
    const root = document.documentElement;
    return [root.scrollWidth - root.clientWidth, root.scrollHeight - root.clientHeight];
  });
  expect(overflow).toEqual([0, 0]);
}

async function shoot(page: Page, name: string): Promise<void> {
  if (!SHOTS_DIR) return;
  mkdirSync(SHOTS_DIR, { recursive: true });
  await page.screenshot({ path: join(SHOTS_DIR, `${name}.png`) });
}

for (const viewport of VIEWPORTS) {
  const size = `${viewport.width}x${viewport.height}`;

  test(`the buzzer keeps one place through every state at ${size}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await open(page);
    let first: Awaited<ReturnType<typeof box>> | undefined;

    for (const [name, state, text] of BUZZER_STATES) {
      await show(page, state);
      await expect(page.getByText(text, { exact: true }), name).toBeVisible();
      const current = await box(buzzer(page));
      first ??= current;
      expect(current, name).toEqual(first);
      expect(current.y + current.height, name).toBeLessThanOrEqual(viewport.height);
      await expectNoPageScroll(page);
      // Boxes, not scroll height: the display font's glyph area is taller than its line.
      const fits = await page.locator('.buzzer-status').evaluate((status) => {
        const outer = status.getBoundingClientRect();
        return [...status.children].every((child) => {
          const inner = child.getBoundingClientRect();
          return inner.top >= outer.top && inner.bottom <= outer.bottom;
        });
      });
      expect(fits, `${name} status fits`).toBe(true);

      const score = page.getByText('Your score: 2');
      if (!state.started) await expect(score).toHaveCount(0);
      else await expect(score, name).toBeInViewport({ ratio: 1 });
      if (viewport === PHONE) await shoot(page, name);
    }
  });

  test(`12 players never scroll the page at ${size}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await open(page);

    for (const [name, state] of [
      ['between', idle()],
      ['game-over', over],
    ] as const) {
      await show(page, state);
      const list = page.getByRole('list', { name: /standings/i });
      const last = list.getByRole('listitem').last();
      await expect(list.getByRole('listitem')).toHaveCount(PLAYERS.length);
      await expectNoPageScroll(page);
      if (viewport === PHONE && name === 'game-over') await shoot(page, name);
      await last.scrollIntoViewIfNeeded();
      await expect(last).toBeInViewport();
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
    }

    await page.evaluate(() => window.fakeHost?.send({ type: 'roomClosed' }));
    await expect(page.getByRole('heading', { name: 'Room closed' })).toBeVisible();
    await expect(page.getByRole('listitem')).toHaveCount(PLAYERS.length);
    await expectNoPageScroll(page);
    if (viewport === PHONE) await shoot(page, 'room-closed');
    const leave = page.getByRole('button', { name: 'Join another room' });
    await leave.scrollIntoViewIfNeeded();
    await expect(leave).toBeInViewport();
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  });
}

test('pressed shows at once, and further taps are still sent', async ({ page }) => {
  await page.setViewportSize(PHONE);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  await show(page, armed());

  await buzzer(page).click();
  await expect(page.getByText('Buzzed! Checking who was first')).toBeVisible();
  await shoot(page, 'pressed');
  await buzzer(page).click();

  const buzzes = await page.evaluate(
    () => window.fakeHost?.received.filter((message) => message.type === 'buzz').length,
  );
  expect(buzzes).toBe(2);
});

test('a player joining restarts neither the flash, the shake nor the slam', async ({ page }) => {
  await open(page);
  await show(page, locked(ME, { players: PLAYERS.slice(0, 2) }));
  await expect(page.getByText("You're up!")).toBeVisible();

  const started = () =>
    page.evaluate(() =>
      document.getAnimations().map((animation) => {
        const { animationName } = animation as CSSAnimation;
        return `${animationName}:${String(animation.startTime)}`;
      }),
    );
  // The one-shot animations leave the list when done, so wait for that and count new ones.
  await expect.poll(async () => (await started()).length).toBe(1);
  const before = await started();
  expect(before[0]).toContain('win-flash');

  await show(page, locked(ME, { players: PLAYERS.slice(0, 3) }));
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => done(undefined))));

  expect(await started()).toEqual(before);
});

test('game over and lost host keep the standings, and the lost host shot', async ({ page }) => {
  await page.setViewportSize(PHONE);
  await open(page);
  await show(page, over);
  await expect(page.getByText(`${WIDE_NAME} wins`)).toBeVisible();
  await page.evaluate(() => window.fakeHost?.disconnect());
  await expect(page.getByRole('heading', { name: 'Host disconnected' })).toBeVisible();
  await expect(page.getByRole('listitem')).toHaveCount(PLAYERS.length);
  await shoot(page, 'host-gone');
});

test('the hidden score unit does not stretch a short page', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await open(page);
  await show(page, idle());
  const list = page.getByRole('list', { name: 'Standings' });
  await expect(list.getByRole('listitem')).toHaveCount(PLAYERS.length);
  // The buzzer screen hides overflow, so lift that to see what the rows alone would do.
  await page.locator('main').evaluate((main) => main.classList.remove('screen--buzzer'));
  await list.evaluate((element) => element.classList.add('standings--probe'));
  await page.addStyleTag({ content: '.standings--probe { max-height: 6rem; overflow-y: auto; }' });

  const heights = await page.evaluate(() => ({
    page: document.documentElement.scrollHeight,
    content: document.querySelector('main')?.getBoundingClientRect().bottom ?? 0,
    viewport: window.innerHeight,
  }));
  expect(heights.page).toBeLessThanOrEqual(Math.ceil(Math.max(heights.content, heights.viewport)));
});

const LAST_ME: readonly Player[] = [
  ...PLAYERS.filter((player) => player.id !== ME),
  { id: ME, name: 'Me', score: 0, presence: 'connected' },
];
const overWith = (players: readonly Player[], score?: number): RoomState => ({
  ...over,
  standings: players.map((player) => ({
    playerId: player.id,
    name: player.name,
    score: player.id === ME ? 0 : (score ?? player.score),
  })),
});

type Rect = Awaited<ReturnType<typeof box>>;

const overlaps = (a: Rect, b: Rect): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

const insideArea = (part: Rect, area: Rect): boolean =>
  part.x >= area.x &&
  part.y >= area.y &&
  part.x + part.width <= area.x + area.width &&
  part.y + part.height <= area.y + area.height;

for (const viewport of [...VIEWPORTS, { width: 667, height: 375 }]) {
  const size = `${viewport.width}x${viewport.height}`;

  test(`the own score of the last of 12 stays in view at ${size}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await open(page);
    let place: Rect | undefined;

    for (const [name, state] of BUZZER_STATES) {
      if (!state.started) continue;
      await show(page, { ...state, players: LAST_ME });
      const score = page.getByText('Your score: 0');
      await expect(score, name).toBeInViewport({ ratio: 1 });
      const current = await box(score);
      place ??= current;
      expect(current, name).toEqual(place);
      // Above the buzzer, where it takes no room from the standings.
      expect(current.y + current.height, name).toBeLessThanOrEqual((await box(buzzer(page))).y);
      expect(overlaps(current, await box(page.locator('.buzzer-status'))), `${name} status`).toBe(
        false,
      );
      const list = page.getByRole('list', { name: 'Standings' });
      if ((await list.count()) > 0) {
        expect(overlaps(current, await box(list)), `${name} list`).toBe(false);
      }
    }

    for (const [name, state] of [
      ['one-winner', overWith(LAST_ME)],
      ['joint-winners', overWith(LAST_ME, 5)],
    ] as const) {
      await show(page, state);
      const list = page.getByRole('list', { name: 'Final standings' });
      const own = list.getByRole('listitem').filter({ hasText: 'You' });
      await expect(own, name).toBeInViewport({ ratio: 1 });
      await expect(own).toContainText('12Me');
      const [outer, inner] = [await box(list), await box(own)];
      expect(inner.y, name).toBeGreaterThanOrEqual(outer.y);
      expect(inner.y + inner.height, name).toBeLessThanOrEqual(outer.y + outer.height + 0.5);
      await shoot(page, `over-${name}-${size}`);
    }
  });

  test(`leaving is not under the old buzzer at ${size}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await open(page);
    await show(page, armed());
    const old = await box(buzzer(page));
    await page.evaluate(() => window.fakeHost?.send({ type: 'roomClosed' }));
    const leave = page.getByRole('button', { name: 'Join another room' });
    await expect(leave).toBeInViewport({ ratio: 1 });

    const centre = { x: old.x + old.width / 2, y: old.y + old.height / 2, width: 1, height: 1 };
    expect(overlaps(await box(leave), centre)).toBe(false);
    await expectNoPageScroll(page);
    await shoot(page, `closed-${size}`);
  });
}

test('tapping the buzzer without pause does not dismiss Room closed', async ({ page }) => {
  await page.setViewportSize(PHONE);
  await open(page);
  await show(page, armed());
  await page.evaluate(() => window.fakeHost?.send({ type: 'roomClosed' }));
  const leave = page.getByRole('button', { name: 'Join another room' });
  const target = await box(leave);
  await page.mouse.click(target.x + target.width / 2, target.y + target.height / 2);
  await expect(page.getByRole('heading', { name: 'Room closed' })).toBeVisible();

  await page.waitForTimeout(650);
  await leave.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Join a game' })).toBeVisible();
});

test('the result describes the focused game over heading', async ({ page }) => {
  await open(page);
  await show(page, idle());
  await show(page, over);
  const heading = page.getByRole('heading', { name: 'Game over' });
  await expect(heading).toBeFocused();
  await expect(heading).toHaveAccessibleDescription(`${WIDE_NAME} wins`);
  await expect(page.locator('[aria-live], [role="status"], [role="alert"]')).toHaveCount(0);
});

// 200% zoom of an 844x390, a 390x844 and a 667x375 phone, and two very short windows.
for (const viewport of [
  { width: 422, height: 195 },
  { width: 195, height: 422 },
  { width: 333, height: 187 },
  { width: 390, height: 300 },
  { width: 320, height: 240 },
]) {
  const size = `${viewport.width}x${viewport.height}`;

  test(`a tiny screen keeps a usable buzzer at ${size}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await open(page);
    let first: Rect | undefined;

    for (const [name, state] of BUZZER_STATES) {
      await show(page, state);
      const button = await box(buzzer(page));
      first ??= button;
      expect(button, name).toEqual(first);
      expect(button.width, name).toBeGreaterThanOrEqual(96);
      expect(button.height, name).toBeGreaterThanOrEqual(96);
      const parts = await page.locator('.buzzer-status > *').all();
      const boxes = [button, ...(await Promise.all(parts.map(box)))];
      const score = page.getByText('Your score: 2');
      if (state.started) {
        boxes.push(await box(score));
        const chip = await box(page.getByRole('button', { name: /Sound (on|off)/ }));
        const text = await score.evaluate((node) => {
          const range = document.createRange();
          range.selectNodeContents(node);
          return range.getBoundingClientRect().right;
        });
        expect(text, `${name} score runs under the chip`).toBeLessThanOrEqual(chip.x);
      }
      const list = page.getByRole('list');
      if ((await list.count()) > 0) boxes.push(await box(list));

      const area = await page.locator('main').boundingBox();
      if (area === null) throw new Error('No screen');
      for (const [index, part] of boxes.entries()) {
        expect(part.y, `${name} top of ${index}`).toBeGreaterThanOrEqual(area.y);
        expect(part.y + part.height, `${name} bottom of ${index}`).toBeLessThanOrEqual(
          area.y + area.height,
        );
        for (const other of boxes.slice(index + 1)) {
          expect(overlaps(part, other), `${name}, part ${index}`).toBe(false);
        }
      }
      await buzzer(page).scrollIntoViewIfNeeded();
      await expect(buzzer(page), name).toBeInViewport({ ratio: 1 });
      await page.evaluate(() => window.scrollTo(0, 0));
      if (['won', 'reopened', 'between-right'].includes(name)) await shoot(page, `${size}-${name}`);
    }
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(width).toBeLessThanOrEqual(viewport.width);
  });
}

test('the rule line stays in view on a 320x568 phone with six players', async ({ page }) => {
  const viewport = { width: 320, height: 568 };
  await page.setViewportSize(viewport);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  const six = PLAYERS.slice(0, 6);
  const rules = ['lockOutAndReopen', 'wrongEndsQuestion'] as const;

  for (const rebuzzRule of rules) {
    for (const [name, state] of BUZZER_STATES) {
      await show(page, { ...state, players: six, settings: { rebuzzRule } });
      const area = await box(page.locator('main'));
      const parts = {
        buzzer: await box(buzzer(page)),
        status: await box(page.locator('.buzzer-status')),
        rule: await box(page.locator('main > .status-text')),
      };
      for (const [part, rect] of Object.entries(parts)) {
        expect(insideArea(rect, area), `${rebuzzRule} ${name} ${part}`).toBe(true);
        expect(
          rect.y + rect.height,
          `${rebuzzRule} ${name} ${part} in viewport`,
        ).toBeLessThanOrEqual(viewport.height);
      }
      expect(overlaps(parts.rule, parts.buzzer), `${rebuzzRule} ${name} rule over buzzer`).toBe(
        false,
      );
    }
  }
});

async function isUncovered(target: Locator): Promise<boolean> {
  return target.evaluate((element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  });
}

test.describe('reconnecting notice', () => {
  for (const viewport of VIEWPORTS) {
    test(`the score and the mute chip stay clear of the notice at ${viewport.width}x${viewport.height}`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await page.goto('harness/components.html?view=reconnect-notice');
      await page.evaluate(() => document.fonts.ready);
      const notice = await box(page.locator('.reconnect-notice'));
      expect(overlaps(notice, await textBox(page.locator('.player-score')))).toBe(false);
      expect(overlaps(notice, await box(page.locator('.screen--buzzer > .mute-chip')))).toBe(false);
      for (const name of ['Try again', 'Leave']) {
        expect(await isUncovered(page.getByRole('button', { name, exact: true })), name).toBe(true);
      }
    });
  }
});

test('a score at the cap keeps clear of the edge and the mute chip at 320x568', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('harness/components.html?view=score-cap');
  await expect(page.locator('.player-score')).toHaveText(`Your score: ${MAX_SCORE}`);
  const score = await textBox(page.locator('.player-score'));
  const chip = await box(page.locator('.screen--buzzer > .mute-chip'));
  expect(score.x).toBeGreaterThanOrEqual(8);
  expect(score.x + score.width).toBeLessThanOrEqual(chip.x - 8);
});

test.describe('game over under the reconnecting notice', () => {
  const GAME_OVER_VIEWS = ['reconnect-notice-game-over', 'reconnect-notice-game-over-12'];
  for (const viewport of VIEWPORTS) {
    for (const view of GAME_OVER_VIEWS) {
      const size = `${viewport.width}x${viewport.height}`;

      test(`${view} keeps the heading and winner line clear of the notice at ${size}`, async ({
        page,
      }) => {
        await page.setViewportSize(viewport);
        await page.goto(`harness/components.html?view=${view}`);
        await page.evaluate(() => document.fonts.ready);
        const notice = await box(page.locator('.reconnect-notice'));
        const noticeBottom = notice.y + notice.height;
        for (const [name, locator] of [
          ['heading', page.getByRole('heading', { name: 'Game over' })],
          ['winner line', page.locator('.winner-line')],
        ] as const) {
          expect((await box(locator)).y, `${name} top under the notice`).toBeGreaterThanOrEqual(
            noticeBottom,
          );
        }
      });

      test(`${view} reaches the standings clear of the notice at ${size}`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await page.goto(`harness/components.html?view=${view}`);
        await page.evaluate(() => document.fonts.ready);
        for (const [name, locator] of [
          ['standings', page.locator('.standings')],
          ['own row', page.locator('.standings__row--own')],
          ['last row', page.locator('.standings__row').last()],
        ] as const) {
          await locator.scrollIntoViewIfNeeded();
          expect(await isUncovered(locator), `${name} under the notice`).toBe(true);
        }
      });
    }
  }
});

test('the buzzer returns to its size and place when the notice goes', async ({ page }) => {
  await page.setViewportSize(PHONE);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  await send(page, { type: 'seatGranted', seatSecret: SEAT_SECRET });
  await show(page, armed());
  const before = await box(buzzer(page));

  await page.evaluate(() => window.fakeHost?.disconnect());
  await expect(page.getByRole('region', { name: 'Connection' })).toBeVisible();
  await page.waitForFunction(() =>
    window.fakeHost?.received.some((sent) => sent.type === 'rejoin'),
  );
  await send(page, { type: 'rejoinChallenge', challenge: SEAT_CHALLENGE });
  await page.waitForFunction(() =>
    window.fakeHost?.received.some((sent) => sent.type === 'rejoinProof'),
  );
  await show(page, armed());

  await expect(page.getByRole('region', { name: 'Connection' })).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      document.documentElement.style.getPropertyValue('--reconnect-notice-height'),
    ),
  ).toBe('');
  expectSameBox(await box(buzzer(page)), before, 'buzzer after reconnecting');
});

for (const viewport of [...VIEWPORTS, { width: 568, height: 320 }]) {
  test(`the buzzer is not cut off under the notice at ${viewport.width}x${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await page.goto('harness/components.html?view=reconnect-notice');
    await page.evaluate(() => document.fonts.ready);
    const area = await box(page.locator('main.screen--buzzer'));
    const button = await box(page.locator('.screen--buzzer .buzzer'));
    expect(button.y + button.height, 'buzzer bottom inside the screen').toBeLessThanOrEqual(
      area.y + area.height,
    );
  });
}

test('the reconnect notice shows the countdown for the host to return', async ({ page }) => {
  await page.setViewportSize(PHONE);
  await page.goto('harness/components.html?view=reconnect-notice');
  await expect(page.locator('.reconnect-notice')).toContainText('120 seconds left');
});

test('a notch shrinks the buzzer under the notice only by the space it takes', async ({ page }) => {
  const insets = { top: 47, bottom: 34 };
  await page.setViewportSize({ width: 390, height: 664 });
  await page.goto('harness/components.html?view=reconnect-notice');
  await page.evaluate(() => document.fonts.ready);
  const notice = page.locator('.reconnect-notice');
  const button = page.locator('.screen--buzzer .buzzer');
  const plain = { notice: await box(notice), button: await box(button), bottom: 16 };

  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setSafeAreaInsetsOverride', { insets });
  await expect.poll(async () => (await box(notice)).height).toBeGreaterThan(plain.notice.height);

  const layoutHeight = () =>
    page
      .locator('.screen--buzzer')
      .evaluate((screen) =>
        parseFloat(getComputedStyle(screen).getPropertyValue('--reconnect-notice-height')),
      );
  await expect.poll(async () => (await box(notice)).height - (await layoutHeight())).toBe(0);

  const taken =
    (await box(notice)).height - plain.notice.height + Math.max(0, insets.bottom - plain.bottom);
  const shrunk = plain.button.height - (await box(button)).height;
  expect(shrunk).toBeGreaterThan(0);
  expect(shrunk).toBeLessThanOrEqual(taken + 1);
});
