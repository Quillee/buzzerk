import {
  expect,
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  type Locator,
  type Page,
} from '@playwright/test';
import { press } from './game';

// The armed buzzer breathes forever, and Playwright never sees it as stable enough to tap.
// Reduced motion removes that animation; the screens spec covers the animation itself.
export const PHONE: BrowserContextOptions = {
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  reducedMotion: 'reduce',
};

export const ROOM_CODE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/;

export async function textBox(locator: Locator): Promise<{
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}> {
  return locator.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const { x, y, width, height } = range.getBoundingClientRect();
    return { x, y, width, height };
  });
}

const openedPages: Page[] = [];

export async function closeOpenedPages(): Promise<void> {
  const contexts = new Set(openedPages.splice(0).map((page) => page.context()));
  await Promise.all([...contexts].map((context) => context.close()));
}

export async function openPage(
  browser: Browser,
  options: BrowserContextOptions = {},
): Promise<Page> {
  const context = await browser.newContext(options);
  return openPageIn(context);
}

// A second page in the same context shares its local and session storage with the first.
export async function openPageIn(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  openedPages.push(page);
  return page;
}

export async function hostRoom(browser: Browser): Promise<{ host: Page; code: string }> {
  const host = await openPage(browser);
  await host.goto('./');
  await host.getByRole('button', { name: 'Host a game' }).click();
  await host.getByRole('button', { name: 'Open room' }).click();
  const roomCode = host.getByRole('img', { name: /^Room code/ });
  await expect(roomCode).toHaveText(ROOM_CODE);
  return { host, code: (await roomCode.textContent()) ?? '' };
}

export async function joinFromLanding(page: Page, code: string, name: string): Promise<void> {
  await page.goto('./');
  await page.getByRole('button', { name: 'Join a game' }).click();
  await submitJoin(page, code, name);
}

export async function joinDirect(page: Page, code: string, name: string): Promise<void> {
  await page.goto(`./join?code=${code}`);
  await page.getByLabel('Your name').fill(name);
  await page.getByRole('button', { name: 'Join room' }).click();
}

export async function submitJoin(page: Page, code: string, name: string): Promise<void> {
  await page.getByLabel('Room code').fill(code.toLowerCase());
  await page.getByLabel('Your name').fill(name);
  await page.getByRole('button', { name: 'Join room' }).click();
}

export function playerNames(page: Page): Locator {
  return page.getByRole('list', { name: 'Players' }).getByRole('listitem');
}

export function playerRow(page: Page, name: string): Locator {
  return playerNames(page).filter({ hasText: name });
}

export function buzzButton(page: Page): Locator {
  return page.getByRole('button', { name: 'Buzz' });
}

// A refresh, a reconnect or a restored room takes seconds (heartbeat and retry timing), so every
// recovery wait gets this limit instead of the 5 second default.
export const RECOVERY_TIMEOUT_MS = 20_000;

export function roomCodeText(host: Page): Locator {
  return host.getByRole('img', { name: /^Room code/ });
}

export function connectionNotice(page: Page): Locator {
  return page.getByRole('region', { name: 'Connection' });
}

export function standingsRow(page: Page, name: string): Locator {
  return page
    .getByRole('list', { name: 'Standings' })
    .getByRole('listitem')
    .filter({ hasText: name });
}

export async function awaitBuzzable(player: Page): Promise<void> {
  await expect(buzzButton(player)).toBeEnabled({ timeout: RECOVERY_TIMEOUT_MS });
}

// Arm, let the named player buzz first, and judge it correct: that player ends with one point.
export async function scoreOnePoint(host: Page, player: Page): Promise<void> {
  await press(host, 'Arm buzzer');
  await awaitBuzzable(player);
  await buzzButton(player).tap();
  await expect(player.getByText("You're up!")).toBeVisible();
  await press(host, 'Correct');
  await expect(player.getByText('Your score: 1')).toBeVisible();
}
