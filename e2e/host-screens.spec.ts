import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';
import {
  buzz,
  closeContexts,
  control,
  DOUBLE_CLICK_SETTLED_MS,
  hostRoom,
  joinPlayers,
  press,
  SETTLED_MS,
  status,
} from './game';
import { DOUBLE_CLICK_SETTLE_MS } from '../src/screens/usePressGuard';
import { textBox } from './helpers';
import {
  DEFAULT_ROOM_SETTINGS,
  type PlayerId,
  type RoomBase,
  type RoomCode,
  type RoomState,
} from '../src/domain/types';

const SHOTS_DIR = process.env.SHOTS_DIR;
const CLOCK_JUMP_MS = 10_000;
const ROSTER_SIZE = 12;
const ROSTER_TIMEOUT_MS = 90_000;
const KEY_REPEAT_MS = 50;
const MIN_TARGET_PX = 44;
const MIN_JUDGMENT_GAP_PX = 32;
const MIN_LABEL_INSET_PX = 8;
const WIDE_NAME = 'W'.repeat(20);
const WIDE = { width: 1280, height: 720 };
const PORTRAIT = { width: 390, height: 844 };
const LANDSCAPE = { width: 844, height: 390 };

type Box = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};
type Boxes = ReadonlyMap<string, Box>;

test.afterEach(closeContexts);

async function shoot(host: Page, name: string): Promise<void> {
  if (!SHOTS_DIR) return;
  mkdirSync(SHOTS_DIR, { recursive: true });
  await host.screenshot({ path: join(SHOTS_DIR, `${name}.png`), fullPage: true });
}

async function buttonBoxes(host: Page): Promise<Boxes> {
  const boxes = new Map<string, Box>();
  for (const button of await host.getByRole('button').all()) {
    const box = await button.boundingBox();
    if (box === null) throw new Error('A button has no box');
    boxes.set(await button.innerText(), box);
  }
  return boxes;
}

function boxOf(boxes: Boxes, name: string): Box {
  const box = boxes.get(name);
  if (box === undefined) throw new Error(`No box for ${name}`);
  return box;
}

const overlaps = (a: Box, b: Box): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

function expectJudgmentsClearOf(locked: Boxes, neighbour: Boxes, label: string): void {
  for (const verdict of ['Correct', 'Incorrect']) {
    for (const [name, box] of neighbour) {
      expect(overlaps(boxOf(locked, verdict), box), `${verdict} over ${name}, ${label}`).toBe(
        false,
      );
    }
  }
}

async function expectNoOverflow(host: Page, viewport: typeof WIDE, label: string): Promise<void> {
  const size = await host.evaluate(() => ({
    width: document.documentElement.scrollWidth,
    height: document.documentElement.scrollHeight,
  }));
  expect(size.width, `${label} width`).toBeLessThanOrEqual(viewport.width);
  if (viewport === WIDE) expect(size.height, `${label} height`).toBeLessThanOrEqual(WIDE.height);
}

test.describe('host game', () => {
  test('judges, undoes, ends the game, plays again and closes the room', async ({ browser }) => {
    const { host, code } = await hostRoom(browser, { viewport: WIDE });
    const [ada, ben] = await joinPlayers(browser, code, ['Ada', 'Ben']);
    const rows = host.getByRole('list', { name: 'Standings' }).getByRole('listitem');

    await press(host, 'Arm buzzer');
    await buzz(ada);
    await expect(host.getByRole('heading', { name: 'Ada', exact: true })).toBeVisible();
    await press(host, 'Correct');
    await expect(status(host)).toContainText('Ada answered correctly');
    await expect(rows).toHaveText(['1Ada1 point', '2Ben0 points']);

    await press(host, 'Undo');
    await expect(host.getByRole('heading', { name: 'Ada', exact: true })).toBeVisible();
    await expect(rows).toHaveText(['1Ada0 points', '1Ben0 points']);
    await expect(ada.getByText("You're up!")).toBeVisible();

    await press(host, 'Incorrect');
    await expect(rows).toHaveText(['1AdaLocked out0 points', '1Ben0 points']);
    await press(host, 'Undo');
    await expect(rows).toHaveText(['1Ada0 points', '1Ben0 points']);
    await press(host, 'Incorrect');
    await buzz(ben);
    await expect(host.getByRole('heading', { name: 'Ben', exact: true })).toBeVisible();
    await expect(rows).toHaveText(['1AdaLocked out0 points', '1Ben0 points']);
    await press(host, 'Correct');
    await expect(rows).toHaveText(['1Ben1 point', '2Ada0 points']);

    await press(host, 'End game');
    await press(host, 'Press again to end game');
    await expect(status(host)).toContainText('Game over');
    await expect(status(host)).toContainText('Ben wins');
    await expect(
      host.getByRole('list', { name: 'Final standings' }).getByRole('listitem'),
    ).toHaveText(['1Ben1 point', '2Ada0 points']);

    await press(host, 'Play again');
    await expect(host.getByRole('list', { name: 'Players' }).getByRole('listitem')).toHaveText([
      'Ada',
      'Ben',
    ]);
    await press(host, 'Arm buzzer');
    await buzz(ben);
    await expect(control(host, 'Correct')).toBeVisible();
    await press(host, 'End question');
    await expect(status(host)).toContainText('Question ended');
    await press(host, 'Close room');
    await press(host, 'Press again to close room');
    await expect(host.getByRole('heading', { name: 'Room closed' })).toBeFocused();
    await expect(ada.getByRole('heading', { name: 'Room closed' })).toBeVisible();
  });

  test('a double click neither ends the game nor judges twice', async ({ browser }) => {
    const { host, code } = await hostRoom(browser, { viewport: WIDE }, { fakeClock: true });
    const [ada] = await joinPlayers(browser, code, ['Ada', 'Ben']);
    await press(host, 'Arm buzzer');
    await buzz(ada);
    await expect(control(host, 'Correct')).toBeVisible();
    // The host's time now moves only by runFor, however slow the machine is.
    await host.clock.pauseAt((await host.evaluate(() => Date.now())) + CLOCK_JUMP_MS);
    await control(host, 'Correct').dblclick();
    await expect(status(host)).toContainText('Ada answered correctly');
    await expect(host.getByRole('listitem')).toHaveText(['1Ada1 point', '2Ben0 points']);

    await host.clock.runFor(SETTLED_MS);
    await control(host, 'End game').dblclick();
    await expect(control(host, 'Press again to end game')).toBeVisible();

    await host.clock.runFor(DOUBLE_CLICK_SETTLE_MS - 1);
    await control(host, 'Press again to end game').click();
    await expect(control(host, 'Press again to end game')).toBeVisible();
    await expect(status(host)).toContainText('Ada answered correctly');

    await host.clock.runFor(1);
    await control(host, 'Press again to end game').click();
    await expect(status(host)).toContainText('Game over');
  });

  test('a slow double click on Arm buzzer, End question or Close room does one thing', async ({
    browser,
  }) => {
    const { host, code } = await hostRoom(browser, { viewport: WIDE }, { fakeClock: true });
    await joinPlayers(browser, code, ['Ada', 'Ben']);
    await host.clock.pauseAt((await host.evaluate(() => Date.now())) + CLOCK_JUMP_MS);
    const clickAgainAfter = async (first: string, second: string, unchanged: string) => {
      const box = await control(host, first).boundingBox();
      if (box === null) throw new Error(`${first} has no box`);
      const click = () => host.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await click();
      await expect(control(host, second)).toBeVisible();
      await host.clock.runFor(DOUBLE_CLICK_SETTLE_MS - 1);
      await click();
      await expect(host.getByText(unchanged)).toBeVisible();
      await expect(control(host, second)).toBeVisible();
      await host.clock.runFor(1);
    };

    await clickAgainAfter('Arm buzzer', 'End question', 'Buzzer is open');
    await clickAgainAfter('End question', 'Arm buzzer', 'Question ended');
    await control(host, 'End game').click();
    await host.clock.runFor(DOUBLE_CLICK_SETTLE_MS);
    await clickAgainAfter('Press again to end game', 'Play again', 'Game over');
    await clickAgainAfter('Play again', 'Arm buzzer', 'Lobby is open');
    await clickAgainAfter('Arm buzzer', 'End question', 'Buzzer is open');
    await control(host, 'End question').click();
    await host.clock.runFor(DOUBLE_CLICK_SETTLE_MS);
    await control(host, 'End game').click();
    await host.clock.runFor(DOUBLE_CLICK_SETTLE_MS);
    await control(host, 'Press again to end game').click();
    await host.clock.runFor(DOUBLE_CLICK_SETTLE_MS);
    await clickAgainAfter('Close room', 'Open a new room', 'No winner this time');
    await control(host, 'Open a new room').click();
    await control(host, 'Open room').click();
    await expect(host.getByText('Lobby is open')).toBeVisible();
  });

  test('a finger that is down on End question when the room locks does nothing', async ({
    browser,
  }) => {
    const { host, code } = await hostRoom(browser, { viewport: PORTRAIT, hasTouch: true });
    const [ada] = await joinPlayers(browser, code, ['Ada']);
    await press(host, 'Arm buzzer');
    await expect(control(host, 'End question')).toBeVisible();
    await host.waitForTimeout(DOUBLE_CLICK_SETTLED_MS);
    const box = await control(host, 'End question').boundingBox();
    if (box === null) throw new Error('End question has no box');
    const touch = await host.context().newCDPSession(host);
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });

    await buzz(ada);
    await expect(control(host, 'Correct')).toBeVisible();
    await host.waitForTimeout(SETTLED_MS);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await host.waitForTimeout(SETTLED_MS);
    await expect(control(host, 'Correct')).toBeVisible();

    await control(host, 'End question').tap();
    await expect(status(host)).toContainText('Question ended');
  });

  test('a keyboard host arms, judges and arms again with one Tab before each press', async ({
    browser,
  }) => {
    const { host, code } = await hostRoom(browser, { viewport: WIDE });
    const [ada] = await joinPlayers(browser, code, ['Ada', 'Ben']);
    const tabThen = async (name: string, key: string) => {
      await host.keyboard.press('Tab');
      await expect(control(host, name)).toBeFocused();
      await host.waitForTimeout(SETTLED_MS);
      await host.keyboard.press(key);
    };
    await expect(control(host, 'Arm buzzer')).toBeEnabled();
    await tabThen('Arm buzzer', 'Enter');
    await expect(status(host)).toBeFocused();
    await buzz(ada);
    await expect(control(host, 'Correct')).toBeVisible();
    await expect(status(host)).toBeFocused();
    await tabThen('Correct', 'Space');
    await expect(status(host)).toBeFocused();
    await tabThen('Arm buzzer', 'Enter');
    await expect(status(host)).toContainText('Buzzer is open');
    await expect(status(host)).toBeFocused();
  });

  test('a held Enter asks for confirmation and never gives it', async ({ browser }) => {
    const { host, code } = await hostRoom(browser, { viewport: WIDE });
    await joinPlayers(browser, code, ['Ada']);
    await control(host, 'Close room').focus();
    await host.keyboard.down('Enter');
    for (let heldMs = 0; heldMs <= DOUBLE_CLICK_SETTLE_MS; heldMs += KEY_REPEAT_MS) {
      await host.waitForTimeout(KEY_REPEAT_MS);
      await host.keyboard.down('Enter');
    }
    await host.keyboard.up('Enter');

    await expect(control(host, 'Press again to close room')).toBeFocused();
    await host.keyboard.press('Enter');
    await expect(host.getByRole('heading', { name: 'Room closed' })).toBeFocused();
  });
});

test.describe('host layout', () => {
  for (const viewport of [WIDE, PORTRAIT, LANDSCAPE]) {
    const size = `${viewport.width}x${viewport.height}`;

    test(`judgments keep clear of every neighbouring control at ${size}`, async ({ browser }) => {
      const { host, code } = await hostRoom(browser, { viewport });
      const [wide, ben] = await joinPlayers(browser, code, [WIDE_NAME, 'Ben']);
      const record = async (visible: string, shot: string): Promise<Boxes> => {
        await expect(control(host, visible)).toBeVisible();
        await expectNoOverflow(host, viewport, shot);
        await shoot(host, `${shot}-${size}`);
        const boxes = await buttonBoxes(host);
        for (const [name, box] of boxes) {
          expect(box.height, `${name} height`).toBeGreaterThanOrEqual(MIN_TARGET_PX);
          expect(box.y + box.height, `${name} is on screen`).toBeLessThanOrEqual(viewport.height);
        }
        return boxes;
      };

      await record('Close room', '1-lobby');
      await press(host, 'Arm buzzer');
      const armed = await record('End question', '2-armed');
      await buzz(wide);
      const locked = await record('Correct', '3-locked-long-name');
      await press(host, 'Incorrect');
      const reopened = await record('Undo', '4-reopened');
      await buzz(ben);
      const relocked = await record('Correct', '5-locked-short-name');
      await press(host, 'Correct');
      const between = await record('Undo', '6-between');
      await press(host, 'Undo');
      const undone = await record('Correct', '7-undone');
      await press(host, 'Correct');
      await press(host, 'End game');
      const asking = await record('Press again to end game', '8-asking');
      await press(host, 'Press again to end game');
      await record('Play again', '9-over');

      expectJudgmentsClearOf(locked, armed, 'before the first buzz');
      expectJudgmentsClearOf(locked, reopened, 'after Incorrect');
      expectJudgmentsClearOf(relocked, reopened, 'before the second buzz');
      expectJudgmentsClearOf(relocked, between, 'after Correct');
      expectJudgmentsClearOf(undone, between, 'after Undo');
      expectJudgmentsClearOf(undone, asking, 'while asking');
      for (const other of [relocked, undone]) {
        for (const name of ['Correct', 'Incorrect', 'End question']) {
          expect(boxOf(other, name), `${name} stays in place`).toEqual(boxOf(locked, name));
        }
      }
      const correct = boxOf(locked, 'Correct');
      const incorrect = boxOf(locked, 'Incorrect');
      expect(incorrect.x - (correct.x + correct.width)).toBeGreaterThanOrEqual(MIN_JUDGMENT_GAP_PX);
      expect(overlaps(boxOf(locked, 'End question'), correct)).toBe(false);
    });
  }

  test('Incorrect keeps its words 8 px clear of its edges on a phone', async ({ browser }) => {
    const { host, code } = await hostRoom(browser, { viewport: PORTRAIT });
    const [ada] = await joinPlayers(browser, code, ['Ada']);
    await press(host, 'Arm buzzer');
    await buzz(ada);
    const incorrect = control(host, 'Incorrect');
    await expect(incorrect).toBeVisible();
    const edge = await incorrect.boundingBox();
    if (edge === null) throw new Error('Incorrect has no box');
    const words = await textBox(incorrect);
    expect(words.x - edge.x).toBeGreaterThanOrEqual(MIN_LABEL_INSET_PX);
    expect(edge.x + edge.width - (words.x + words.width)).toBeGreaterThanOrEqual(
      MIN_LABEL_INSET_PX,
    );
  });

  test('a player joining does not move the controls of a phone host', async ({ browser }) => {
    const { host, code } = await hostRoom(browser, { viewport: PORTRAIT });
    await joinPlayers(browser, code, ['Ada']);
    await expect(host.getByText('1 of 12 players')).toBeVisible();
    const before = await buttonBoxes(host);

    await joinPlayers(browser, code, ['Ben', 'Cat']);
    await expect(host.getByText('3 of 12 players')).toBeVisible();

    expect(await buttonBoxes(host)).toEqual(before);
  });

  async function openFullRoom(browser: Browser) {
    const { host, code } = await hostRoom(browser, { viewport: WIDE });
    const names = Array.from(
      { length: ROSTER_SIZE },
      (_, index) => `${'W'.repeat(18)}${String(index + 1).padStart(2, '0')}`,
    );
    const players = await joinPlayers(browser, code, names);
    const expectAllFits = async (visible: string, shot: string) => {
      await expect(control(host, visible)).toBeInViewport({ ratio: 1 });
      const rows = host.getByRole('listitem');
      await expect(rows).toHaveCount(ROSTER_SIZE);
      await expect(rows.last()).toBeInViewport({ ratio: 1 });
      await expectNoOverflow(host, WIDE, shot);
      await shoot(host, `12-${shot}`);
    };
    const expectFits = async (visible: string, shot: string) => {
      await expectAllFits(visible, shot);
      await expect(host.getByRole('img', { name: /^Room code/ })).toBeInViewport({ ratio: 1 });
    };
    return { host, players, expectFits, expectAllFits };
  }

  test('12 players with 20-character names fit 1280x720 while all answer wrong', async ({
    browser,
  }) => {
    test.setTimeout(ROSTER_TIMEOUT_MS);
    const { host, players, expectFits } = await openFullRoom(browser);

    await expectFits('Arm buzzer', 'lobby');
    await press(host, 'Arm buzzer');
    await expectFits('End question', 'armed');
    for (const player of players) {
      await buzz(player);
      await expectFits('Correct', 'locked');
      await press(host, 'Incorrect');
    }
    await expect(status(host)).toContainText('Nobody else can buzz');
    await expectFits('Undo', 'all-wrong');
  });

  test('12 joint winners with 20-character names fit 1280x720, also after the room closes', async ({
    browser,
  }) => {
    test.setTimeout(ROSTER_TIMEOUT_MS);
    const { host, players, expectFits, expectAllFits } = await openFullRoom(browser);

    for (const player of players) {
      await press(host, 'Arm buzzer');
      await buzz(player);
      await press(host, 'Correct');
    }
    await expectFits('Undo', 'between');
    await press(host, 'End game');
    await expectFits('Press again to end game', 'asking');
    await press(host, 'Press again to end game');
    await expectFits('Play again', 'joint-winners');
    const winners = await host.getByText(/ win$/).innerText();
    await press(host, 'Close room');
    await expect(host.getByRole('heading', { name: 'Room closed' })).toBeInViewport({ ratio: 1 });
    await expectAllFits('Open a new room', 'closed');
    await expect(host.getByText(winners, { exact: true })).toBeInViewport({ ratio: 1 });
  });
});

test.describe('host layout with names of every width', () => {
  const NAMES = [
    '山田太郎さんのチームです',
    '山田太郎さんのチームです山田太郎さんのチ',
    'Щ'.repeat(12),
    'Щ'.repeat(20),
    WIDE_NAME,
    '😀🎉👩‍🚀🏳️‍🌈',
    '😀'.repeat(10),
    '\ufdfd'.repeat(20),
    '\ufdfd'.repeat(6),
    'Ada',
  ];
  const BASE = {
    code: 'WXYZ' as RoomCode,
    settings: DEFAULT_ROOM_SETTINGS,
    started: true,
    opening: 1,
    barred: [],
  };

  const roomsFor = (name: string): readonly (readonly [string, RoomState])[] => {
    const players = Array.from({ length: ROSTER_SIZE }, (_, index) => ({
      id: `p${index}` as PlayerId,
      name: index === 0 ? name : `${name.slice(0, -2)}${String(index).padStart(2, '0')}`,
      score: 1,
      presence: 'connected' as const,
    }));
    const id = 'p0' as PlayerId;
    const standings = players.map((player) => ({ ...player, playerId: player.id }));
    const base: RoomBase = { ...BASE, players, lastJudgment: null };
    const right = { playerId: id, verdict: 'correct', points: 1 } as const;
    const wrong = { playerId: id, verdict: 'incorrect', points: 0 } as const;
    const armed = { ...base, phase: 'armed', armedAt: 0, candidates: [] } as const;
    const over = (winners: number): RoomState => ({
      ...base,
      phase: 'over',
      standings: standings.map((entry, index) => ({ ...entry, score: index < winners ? 1 : 0 })),
    });
    return [
      ['lobby', { ...base, phase: 'idle', interrupted: false, started: false }],
      ['armed', armed],
      ['locked', { ...base, phase: 'locked', winnerId: id }],
      ['reopened', { ...armed, opening: 2, lastJudgment: wrong }],
      ['right', { ...base, phase: 'idle', interrupted: false, lastJudgment: right }],
      ['all-wrong', { ...base, phase: 'idle', interrupted: false, lastJudgment: wrong }],
      ['ended', { ...base, phase: 'idle', interrupted: false }],
      ['no-winner', over(0)],
      ['one-winner', over(1)],
      ['three-winners', over(3)],
      ['all-win', over(ROSTER_SIZE)],
    ];
  };

  async function openHost(page: Page, viewport: typeof WIDE): Promise<void> {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('harness/components.html?view=host-game');
    await page.waitForFunction(() => window.showHostRoom !== undefined);
    await page.evaluate(() => document.fonts.ready);
  }

  // One call for each room, because there are about a hundred of them.
  const showAndMeasure = (page: Page, room: RoomState) =>
    page.evaluate(async (sent) => {
      window.showHostRoom?.(sent);
      await new Promise((done) => requestAnimationFrame(done));
      const buttons = [
        ...document.querySelectorAll<HTMLButtonElement>('.host-controls button'),
      ].map((button) => {
        const { x, y, width, height } = button.getBoundingClientRect();
        return [button.innerText, { x, y, width, height }] as const;
      });
      // Offsets, not rendered boxes, because the tilt turns the corners out of the area.
      const area = document.querySelector<HTMLElement>('[aria-label="Game status"]');
      const content = area?.firstElementChild;
      if (!area || !(content instanceof HTMLElement)) throw new Error('No status');
      return { buttons, textHeight: content.offsetHeight, areaHeight: area.clientHeight };
    }, room);

  const isBetween = (room: RoomState): boolean => room.phase === 'idle' && room.started;

  const show = (page: Page, room: RoomState) =>
    page.evaluate((sent) => window.showHostRoom?.(sent), room);

  for (const viewport of [
    WIDE,
    { width: 1920, height: 1080 },
    { width: 1024, height: 768 },
    { width: 768, height: 1024 },
    LANDSCAPE,
    PORTRAIT,
    { width: 320, height: 568 },
  ]) {
    const size = `${viewport.width}x${viewport.height}`;

    test(`no name moves a control or leaves the status area at ${size}`, async ({ page }) => {
      test.setTimeout(ROSTER_TIMEOUT_MS);
      await openHost(page, viewport);
      const places = new Map<string, Box>();

      for (const [index, name] of NAMES.entries()) {
        for (const [phase, room] of roomsFor(name)) {
          const label = `${phase} with ${name}`;
          const measured = await showAndMeasure(page, room);
          expect(measured.buttons.length, label).toBeGreaterThan(0);
          for (const [button, box] of measured.buttons) {
            // Close room has a second place, beside End game.
            const key = button === 'Close room' && isBetween(room) ? 'Close room, between' : button;
            const place = places.get(key) ?? box;
            places.set(key, place);
            expect(box, `${button}, ${label}`).toEqual(place);
          }
          expect(measured.textHeight, `text height, ${label}`).toBeLessThanOrEqual(
            measured.areaHeight,
          );
          if (index < 2) await shoot(page, `names-${size}-${index}-${phase}`);
        }
      }
      expect(boxOf(places, 'Arm buzzer')).toEqual(boxOf(places, 'End question'));
      expect(boxOf(places, 'Arm buzzer')).toEqual(boxOf(places, 'Play again'));
      // A double click that ends the game or undoes must not reach what comes next.
      for (const next of ['Play again', 'Close room']) {
        expect(overlaps(boxOf(places, 'End game'), boxOf(places, next)), next).toBe(false);
      }
      for (const next of ['Correct', 'Incorrect', 'End question']) {
        expect(overlaps(boxOf(places, 'Undo'), boxOf(places, next)), next).toBe(false);
      }
      for (const [button, box] of places) {
        if (button === 'Correct' || button === 'Incorrect') continue;
        for (const verdict of ['Correct', 'Incorrect']) {
          expect(overlaps(boxOf(places, verdict), box), `${verdict} over ${button}`).toBe(false);
        }
      }
      await expectNoOverflow(page, viewport, size);

      // The area keeps its height even for text that no rule above has foreseen.
      const before = await buttonBoxes(page);
      await status(page)
        .locator('.stack')
        .evaluate((text) => text.append(document.createElement('br'), 'word '.repeat(500)));
      expect(await buttonBoxes(page)).toEqual(before);
    });

    test(`the full winner name is in the standings and the heading at ${size}`, async ({
      page,
    }) => {
      await openHost(page, viewport);
      for (const name of NAMES.slice(0, 5)) {
        const locked = roomsFor(name).find(([phase]) => phase === 'locked');
        if (locked === undefined) throw new Error('No locked room');
        await show(page, locked[1]);
        const heading = status(page).getByRole('heading', { name, exact: true });
        await expect(heading).toBeVisible();
        const hiddenLines = await heading.evaluate((text) =>
          Math.round(
            (text.scrollHeight - text.clientHeight) /
              Number.parseFloat(getComputedStyle(text).fontSize),
          ),
        );
        expect(hiddenLines, `${name} in the heading`).toBe(0);
        const row = page.getByRole('listitem').first().getByText(name, { exact: true });
        const isCut = await row.evaluate((text) => text.scrollWidth > text.clientWidth);
        expect(isCut, name).toBe(false);
      }
    });

    test(`asking for confirmation does not make a button taller at ${size}`, async ({ page }) => {
      await page.clock.install();
      await openHost(page, viewport);
      const between = roomsFor('Ada').find(([phase]) => phase === 'right');
      if (between === undefined) throw new Error('No room between questions');
      await show(page, between[1]);
      await page.clock.runFor(SETTLED_MS);

      for (const action of ['end game', 'close room']) {
        const label = `${action.charAt(0).toUpperCase()}${action.slice(1)}`;
        await control(page, label).scrollIntoViewIfNeeded();
        const before = await control(page, label).boundingBox();
        await control(page, label).click();
        const asking = control(page, `Press again to ${action}`);
        expect(await asking.boundingBox()).toEqual(before);
        const spills = await asking.evaluate(
          (button) =>
            button.scrollHeight > button.clientHeight || button.scrollWidth > button.clientWidth,
        );
        expect(spills, `${label} label`).toBe(false);
        await shoot(page, `asking-${size}-${action.replace(' ', '-')}`);
        await page.clock.runFor(SETTLED_MS);
      }
    });
  }
});
