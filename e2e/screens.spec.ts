import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  expect,
  test,
  type Browser,
  type BrowserContextOptions,
  type Locator,
  type Page,
} from '@playwright/test';
import { closeContexts, joinPlayers } from './game';

const PHONE: BrowserContextOptions = { viewport: { width: 390, height: 844 }, hasTouch: true };
const DESKTOP: BrowserContextOptions = { viewport: { width: 1280, height: 800 } };
const ROOM_CODE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/;
const SHOTS_DIR = process.env.SHOTS_DIR;
const JOIN_RESULT_TIMEOUT_MS = 15_000;
const ROSTER_TIMEOUT_MS = 90_000;
const BUZZ_WINDOW_WAIT_MS = 1_000;
const BOX_TOLERANCE_PX = 1;
const ROSTER_SIZE = 12;
const SMALL_PHONE_VIEWPORT = { width: 320, height: 568 };
const PHONE_VIEWPORT = { width: 390, height: 844 };
const LANDSCAPE_VIEWPORT = { width: 844, height: 390 };
const SMALL_LANDSCAPE_VIEWPORT = { width: 667, height: 375 };
const HOST_720_VIEWPORT = { width: 1280, height: 720 };
const TWENTY_CHAR_WINNER = 'WWWWWWWWWWWWWWWWWWWW';
const TWENTY_CHARS = 20;
const SURFACE_DISABLED = 'rgb(58, 58, 55)';
const ACTION_BUZZER = 'rgb(226, 75, 74)';
const ACCENT_WIN = 'rgb(212, 83, 126)';
const TILT_SINE = Math.sin((-2 * Math.PI) / 180);

type Viewport = { readonly width: number; readonly height: number };
type Box = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

const openedPages: Page[] = [];

test.afterEach(async () => {
  await closeContexts();
  await Promise.all(openedPages.splice(0).map((page) => page.context().close()));
});

async function openPage(browser: Browser, options: BrowserContextOptions = {}): Promise<Page> {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  openedPages.push(page);
  return page;
}

async function expectFitsWidth(page: Page): Promise<void> {
  const widths = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(widths.scroll).toBeLessThanOrEqual(widths.client);
}

async function shoot(page: Page, name: string): Promise<void> {
  if (!SHOTS_DIR) return;
  mkdirSync(SHOTS_DIR, { recursive: true });
  await page.screenshot({ path: join(SHOTS_DIR, `${name}.png`), fullPage: true });
}

async function hostRoom(
  browser: Browser,
  options: BrowserContextOptions = {},
  { frozenTimers = false }: { readonly frozenTimers?: boolean } = {},
) {
  const host = await openPage(browser, options);
  if (frozenTimers) await host.clock.install();
  await host.goto('./');
  await host.getByRole('button', { name: 'Host a game' }).click();
  await host.getByRole('button', { name: 'Open room' }).click();
  const roomCode = host.getByRole('img', { name: /^Room code/ });
  await expect(roomCode).toHaveText(ROOM_CODE);
  return { host, code: (await roomCode.textContent()) ?? '' };
}

async function joinFromLanding(page: Page, code: string, name: string): Promise<void> {
  await page.goto('./');
  await page.getByRole('button', { name: 'Join a game' }).click();
  await submitJoin(page, code, name);
}

async function joinDirect(page: Page, code: string, name: string): Promise<void> {
  await page.goto(`./join?code=${code}`);
  await page.getByLabel('Your name').fill(name);
  await page.getByRole('button', { name: 'Join room' }).click();
}

async function submitJoin(page: Page, code: string, name: string): Promise<void> {
  await page.getByLabel('Room code').fill(code.toLowerCase());
  await page.getByLabel('Your name').fill(name);
  await page.getByRole('button', { name: 'Join room' }).click();
}

function buzzButton(page: Page): Locator {
  return page.getByRole('button', { name: 'Buzz' });
}

async function buzzWithKeyboard(page: Page): Promise<void> {
  await buzzButton(page).focus();
  await page.keyboard.press('Space');
}

function style(locator: Locator, property: string): Promise<string> {
  return locator.evaluate(
    (element, name) => getComputedStyle(element).getPropertyValue(name),
    property,
  );
}

function rosterName(number: number): string {
  return `Long player names ${String(number).padStart(2, '0')}`;
}

function phoneAt(viewport: Viewport): BrowserContextOptions {
  return { viewport, hasTouch: true, reducedMotion: 'reduce' };
}

async function expectAllWaiting(pages: readonly Page[]): Promise<void> {
  await Promise.all(
    pages.map((page) => expect(page.getByText('Waiting for the host')).toBeVisible()),
  );
}

async function requireBox(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error('Expected the element to have a bounding box');
  return box;
}

function expectInsideViewport(box: Box, viewport: Viewport, label: string): void {
  expect(box.x, `${label} left edge`).toBeGreaterThanOrEqual(0);
  expect(box.y, `${label} top edge`).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width, `${label} right edge`).toBeLessThanOrEqual(viewport.width);
  expect(box.y + box.height, `${label} bottom edge`).toBeLessThanOrEqual(viewport.height);
}

function expectSameBox(actual: Box, expected: Box, label: string): void {
  for (const key of ['x', 'y', 'width', 'height'] as const) {
    expect(Math.abs(actual[key] - expected[key]), `${label} ${key}`).toBeLessThanOrEqual(
      BOX_TOLERANCE_PX,
    );
  }
}

async function expectVisibleInViewport(
  locator: Locator,
  viewport: Viewport,
  label: string,
): Promise<void> {
  await expect(locator, label).toBeVisible();
  expectInsideViewport(await requireBox(locator), viewport, label);
}

async function expectNoScrolling(page: Page): Promise<void> {
  const sizes = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    scrollHeight: document.documentElement.scrollHeight,
    clientHeight: document.documentElement.clientHeight,
  }));
  expect(sizes.scrollWidth).toBeLessThanOrEqual(sizes.clientWidth);
  expect(sizes.scrollHeight).toBeLessThanOrEqual(sizes.clientHeight);
}

test.describe('screens', () => {
  test('landing, join and join error fit a 390x844 phone', async ({ browser }) => {
    const player = await openPage(browser, PHONE);

    await player.goto('./');
    await expect(player.getByRole('heading', { name: 'Buzzerk' })).toBeVisible();
    await expectFitsWidth(player);
    await shoot(player, 'landing');

    await player.getByRole('button', { name: 'Join a game' }).click();
    await expect(player.getByLabel('Room code')).toBeVisible();
    await expectFitsWidth(player);
    await shoot(player, 'join');

    await submitJoin(player, 'ZZZZ', 'Cy');
    await expect(player.getByRole('alert')).toBeVisible({ timeout: JOIN_RESULT_TIMEOUT_MS });
    await expectFitsWidth(player);
    await shoot(player, 'join-error');
  });

  test('player waiting, armed and won and locked out fit a 390x844 phone', async ({ browser }) => {
    const { host, code } = await hostRoom(browser);
    const ada = await openPage(browser, PHONE);
    await joinFromLanding(ada, code, 'Ada');
    await expect(ada.getByText('Waiting for the host')).toBeVisible();
    const ben = await openPage(browser, PHONE);
    await joinDirect(ben, code, 'Ben');
    await expect(ben.getByText('Waiting for the host')).toBeVisible();
    await expectFitsWidth(ben);
    await shoot(ben, 'player-waiting');

    await host.getByRole('button', { name: 'Arm buzzer' }).click();
    await expect(buzzButton(ada)).toBeEnabled();
    await expect(buzzButton(ben)).toBeEnabled();
    await expect(ben.getByText('Buzzer is open')).toBeVisible();
    await expectFitsWidth(ben);
    await shoot(ben, 'armed');

    await buzzWithKeyboard(ada);
    await expect(ada.getByText("You're up!")).toBeVisible();
    await expectFitsWidth(ada);
    await shoot(ada, 'won');

    await expect(ben.getByText('Ada buzzed first')).toBeVisible();
    await expectFitsWidth(ben);
    await shoot(ben, 'locked-out');
  });

  test('host idle with two players, armed and locked fit 1280x800', async ({ browser }) => {
    const { host, code } = await hostRoom(browser, DESKTOP);
    const ada = await openPage(browser, PHONE);
    await joinFromLanding(ada, code, 'Ada');
    await expect(ada.getByText('Waiting for the host')).toBeVisible();
    const ben = await openPage(browser, PHONE);
    await joinDirect(ben, code, 'Ben');
    await expect(ben.getByText('Waiting for the host')).toBeVisible();
    await expect(host.getByText('2 of 12 players')).toBeVisible();
    await expectFitsWidth(host);
    await shoot(host, 'host-idle');

    await host.getByRole('button', { name: 'Arm buzzer' }).click();
    await expect(host.getByText('Buzzer is open')).toBeVisible();
    await expect(buzzButton(ada)).toBeEnabled();
    await expectFitsWidth(host);
    await shoot(host, 'host-armed');

    await buzzWithKeyboard(ada);
    await expect(host.getByRole('heading', { name: 'Ada', exact: true })).toBeVisible();
    await expectFitsWidth(host);
    await shoot(host, 'host-locked');
  });

  test('the armed buzzer has no animation under reduced motion', async ({ browser }) => {
    const { host, code } = await hostRoom(browser);
    const ada = await openPage(browser, PHONE);
    await ada.emulateMedia({ reducedMotion: 'reduce' });
    await joinFromLanding(ada, code, 'Ada');
    await expect(ada.getByText('Waiting for the host')).toBeVisible();
    await host.getByRole('button', { name: 'Arm buzzer' }).click();
    await expect(buzzButton(ada)).toBeEnabled();
    await expectFitsWidth(ada);

    const animationName = await buzzButton(ada).evaluate(
      (element) => getComputedStyle(element).animationName,
    );
    expect(animationName).toBe('none');
  });
});

test.describe('buzzer position', () => {
  for (const viewport of [
    PHONE_VIEWPORT,
    SMALL_PHONE_VIEWPORT,
    LANDSCAPE_VIEWPORT,
    SMALL_LANDSCAPE_VIEWPORT,
  ]) {
    test(`the buzzer stays in one place in every state at ${viewport.width}x${viewport.height}`, async ({
      browser,
    }) => {
      const { host, code } = await hostRoom(browser);
      const ada = await openPage(browser, phoneAt(viewport));
      await joinFromLanding(ada, code, TWENTY_CHAR_WINNER);
      await expect(ada.getByText('Waiting for the host')).toBeVisible();
      const ben = await openPage(browser, phoneAt(viewport));
      await joinDirect(ben, code, 'Ben');
      await expect(ben.getByText('Waiting for the host')).toBeVisible();

      const waiting = await requireBox(buzzButton(ben));
      expectInsideViewport(waiting, viewport, 'waiting');
      expectSameBox(await requireBox(buzzButton(ada)), waiting, 'waiting for ada');
      await expectNoScrolling(ben);
      await expectVisibleInViewport(
        ben.getByText('Waiting for the host'),
        viewport,
        'waiting status',
      );

      await host.getByRole('button', { name: 'Arm buzzer' }).click();
      await expectVisibleInViewport(ben.getByText('Buzzer is open'), viewport, 'armed status');
      await expect(buzzButton(ada)).toBeEnabled();
      expectSameBox(await requireBox(buzzButton(ben)), waiting, 'armed');
      expectSameBox(await requireBox(buzzButton(ada)), waiting, 'armed for ada');

      await buzzWithKeyboard(ada);
      await expectVisibleInViewport(ada.getByText("You're up!"), viewport, 'won status');
      expectSameBox(await requireBox(buzzButton(ada)), waiting, 'won');
      await expectNoScrolling(ada);

      await expectVisibleInViewport(
        ben.getByText(`${TWENTY_CHAR_WINNER} buzzed first`),
        viewport,
        'locked out status',
      );
      const lockedOut = await requireBox(buzzButton(ben));
      expectSameBox(lockedOut, waiting, 'locked out');
      expectInsideViewport(lockedOut, viewport, 'locked out');
      await expectNoScrolling(ben);
      await shoot(ben, `buzzer-locked-${viewport.width}`);
    });
  }

  test('a player who has buzzed sees the checking state until the host closes the window', async ({
    browser,
  }) => {
    const { host, code } = await hostRoom(browser, {}, { frozenTimers: true });
    const ada = await openPage(browser, phoneAt(PHONE_VIEWPORT));
    await joinFromLanding(ada, code, 'Ada');
    await expect(ada.getByText('Waiting for the host')).toBeVisible();
    await host.getByRole('button', { name: 'Arm buzzer' }).click();
    await expect(buzzButton(ada)).toBeEnabled();

    await buzzWithKeyboard(ada);
    await expect(ada.getByText('Buzzed! Checking who was first')).toBeVisible();
    await shoot(ada, 'pressed');

    await host.clock.runFor(BUZZ_WINDOW_WAIT_MS);
    await expect(ada.getByText("You're up!")).toBeVisible();
  });

  test('a full waiting list scrolls inside a 320x568 phone and leaves the page still', async ({
    browser,
  }) => {
    test.setTimeout(ROSTER_TIMEOUT_MS);
    const { code } = await hostRoom(browser);
    const names = Array.from({ length: ROSTER_SIZE }, (_, index) => rosterName(index + 1));
    const pages = await joinPlayers(browser, code, names, phoneAt(SMALL_PHONE_VIEWPORT));
    await expectAllWaiting(pages);
    const viewer = pages[0];
    if (viewer === undefined) throw new Error('The roster has no first player');

    const players = viewer.getByRole('list', { name: 'Players' }).getByRole('listitem');
    await expect(players).toHaveCount(ROSTER_SIZE);
    await expectNoScrolling(viewer);
    await expectVisibleInViewport(buzzButton(viewer), SMALL_PHONE_VIEWPORT, 'waiting buzzer');

    const lastName = players.nth(ROSTER_SIZE - 1);
    await lastName.scrollIntoViewIfNeeded();
    await expect(lastName).toHaveText(rosterName(ROSTER_SIZE));
    await expect(lastName).toBeInViewport();
    expect(await viewer.evaluate(() => window.scrollY)).toBe(0);
  });
});

test.describe('design rules', () => {
  test('armed breathes, pressed sinks, won flashes the accent and tilts, locked out stays grey', async ({
    browser,
  }) => {
    const { host, code } = await hostRoom(browser, {}, { frozenTimers: true });
    const ada = await openPage(browser, PHONE);
    await joinFromLanding(ada, code, 'Ada');
    await expect(ada.getByText('Waiting for the host')).toBeVisible();
    const ben = await openPage(browser, PHONE);
    await joinDirect(ben, code, 'Ben');
    await expect(ben.getByText('Waiting for the host')).toBeVisible();

    await host.getByRole('button', { name: 'Arm buzzer' }).click();
    await expect(buzzButton(ada)).toBeEnabled();
    expect(await style(buzzButton(ada), 'animation-name')).toBe('breathe');
    expect(await style(buzzButton(ada), 'background-color')).toBe(ACTION_BUZZER);

    await buzzWithKeyboard(ada);
    await expect(ada.getByText('Buzzed! Checking who was first')).toBeVisible();
    expect(await style(buzzButton(ada), 'animation-name')).toBe('none');
    expect(await style(buzzButton(ada), 'transform')).toBe('matrix(0.96, 0, 0, 0.96, 0, 0)');
    expect(await style(buzzButton(ada), 'box-shadow')).not.toBe('none');

    await host.clock.runFor(BUZZ_WINDOW_WAIT_MS);
    await expect(ada.getByText("You're up!")).toBeVisible();
    expect(await style(ada.locator('.win-flash'), 'background-color')).toBe(ACCENT_WIN);
    expect(await style(buzzButton(ada), 'background-color')).toBe(ACTION_BUZZER);
    expect(await style(buzzButton(ada), 'animation-name')).toBe('slam');
    // The shake rests on the tilt once it has played.
    await expect
      .poll(async () =>
        Number((await style(ada.getByText("You're up!"), 'transform')).split(',')[1]),
      )
      .toBeCloseTo(TILT_SINE, 4);

    await expect(ben.getByText('Ada buzzed first')).toBeVisible();
    expect(await style(buzzButton(ben), 'background-color')).toBe(SURFACE_DISABLED);
  });

  test('the primary button is bold enough to count as large text', async ({ browser }) => {
    const page = await openPage(browser, PHONE);
    await page.goto('./');
    const button = page.getByRole('button', { name: 'Host a game' });

    expect(await style(button, 'font-weight')).toBe('700');
    expect(await style(button, 'font-size')).toBe('20px');
    const loaded = await page.evaluate(async () => {
      await document.fonts.ready;
      return [...document.fonts].some(
        (face) =>
          face.family.includes('Space Grotesk') &&
          face.weight === '700' &&
          face.status === 'loaded',
      );
    });
    expect(loaded).toBe(true);
  });

  test('a heading focused by script has no outline', async ({ browser }) => {
    const page = await openPage(browser);
    await page.goto('./');
    await page.getByRole('button', { name: 'Join a game' }).focus();
    await page.keyboard.press('Enter');
    const heading = page.getByRole('heading', { level: 1, name: 'Join a game' });

    await expect(heading).toBeFocused();
    expect(await style(heading, 'outline-style')).toBe('none');
  });

  for (const viewport of [LANDSCAPE_VIEWPORT, SMALL_LANDSCAPE_VIEWPORT]) {
    test(`the lobby sits beside the buzzer at ${viewport.width}x${viewport.height}`, async ({
      browser,
    }) => {
      const { code } = await hostRoom(browser);
      const ada = await openPage(browser, phoneAt(viewport));
      await joinDirect(ada, code, TWENTY_CHAR_WINNER);
      await expect(ada.getByText('Waiting for the host')).toBeVisible();

      const list = ada.getByRole('list', { name: 'Players' });
      await expectVisibleInViewport(list.getByRole('listitem').first(), viewport, 'own name');
      const listBox = await requireBox(list);
      const buzzerBox = await requireBox(buzzButton(ada));
      expect(listBox.x).toBeGreaterThanOrEqual(buzzerBox.x + buzzerBox.width);
      await expectNoScrolling(ada);
      await shoot(ada, `waiting-landscape-${viewport.width}`);
    });
  }
});

test.describe('host with a full room', () => {
  test('12 players with 20 character names fit 1280x720 in idle, armed and locked', async ({
    browser,
  }) => {
    test.setTimeout(ROSTER_TIMEOUT_MS);
    const { host, code } = await hostRoom(browser, { viewport: HOST_720_VIEWPORT });
    const names = Array.from({ length: ROSTER_SIZE }, (_, index) => rosterName(index + 1));
    for (const name of names) expect(name).toHaveLength(TWENTY_CHARS);
    const pages = await joinPlayers(browser, code, names, phoneAt(PHONE_VIEWPORT));
    await expectAllWaiting(pages);
    const lastPlayer = pages[ROSTER_SIZE - 1];
    if (lastPlayer === undefined) throw new Error('The roster has no last player');

    const roomCode = host.getByRole('img', { name: /^Room code/ });
    const playerItems = host.getByRole('list', { name: 'Players' }).getByRole('listitem');
    await expect(host.getByText('12 of 12 players')).toBeVisible();
    await expect(playerItems).toHaveText(names);
    await expectVisibleInViewport(roomCode, HOST_720_VIEWPORT, 'idle room code');
    for (let index = 0; index < ROSTER_SIZE; index += 1) {
      await expectVisibleInViewport(
        playerItems.nth(index),
        HOST_720_VIEWPORT,
        `idle name ${index}`,
      );
    }
    const arm = host.getByRole('button', { name: 'Arm buzzer' });
    await expectVisibleInViewport(arm, HOST_720_VIEWPORT, 'idle button');
    const armBox = await requireBox(arm);
    const listBox = await requireBox(host.getByRole('list', { name: 'Players' }));
    expect(listBox.x, 'players sit beside the button').toBeGreaterThanOrEqual(
      armBox.x + armBox.width,
    );
    await expectNoScrolling(host);
    await shoot(host, 'host-12-idle');

    const standingRows = host.getByRole('list', { name: 'Standings' }).getByRole('listitem');
    await arm.click();
    await expect(host.getByText('Buzzer is open')).toBeVisible();
    await expectVisibleInViewport(roomCode, HOST_720_VIEWPORT, 'armed room code');
    await expectVisibleInViewport(
      host.getByRole('button', { name: 'End question' }),
      HOST_720_VIEWPORT,
      'armed button',
    );
    await expect(standingRows).toHaveText(names.map((name) => `1${name}0 points`));
    for (let index = 0; index < ROSTER_SIZE; index += 1) {
      await expectVisibleInViewport(
        standingRows.nth(index),
        HOST_720_VIEWPORT,
        `armed name ${index}`,
      );
    }
    await expectNoScrolling(host);

    await buzzWithKeyboard(lastPlayer);
    const winner = host.getByRole('heading', { name: rosterName(ROSTER_SIZE), exact: true });
    await expectVisibleInViewport(winner, HOST_720_VIEWPORT, 'locked winner');
    await expectVisibleInViewport(roomCode, HOST_720_VIEWPORT, 'locked room code');
    await expectVisibleInViewport(
      host.getByRole('button', { name: 'End question' }),
      HOST_720_VIEWPORT,
      'locked button',
    );
    for (let index = 0; index < ROSTER_SIZE; index += 1) {
      await expectVisibleInViewport(
        standingRows.nth(index),
        HOST_720_VIEWPORT,
        `locked name ${index}`,
      );
    }
    await expectNoScrolling(host);
    await shoot(host, 'host-12-locked');
  });
});
