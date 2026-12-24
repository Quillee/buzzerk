import {
  expect,
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  type Locator,
  type Page,
} from '@playwright/test';

// The armed buzzer breathes forever, and Playwright never sees it as stable enough to tap.
// Reduced motion removes that animation; the screens spec covers the animation itself.
export const PHONE: BrowserContextOptions = {
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  reducedMotion: 'reduce',
};
export const ROOM_CODE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/;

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
