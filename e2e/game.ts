import {
  expect,
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  type Locator,
  type Page,
} from '@playwright/test';
import { DOUBLE_CLICK_SETTLE_MS, PRESS_SETTLE_MS } from '../src/screens/usePressGuard';

const ROOM_CODE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/;
const MARGIN_MS = 50;
// Nothing on the page shows that a press guard has ended, so tests wait it out.
export const SETTLED_MS = PRESS_SETTLE_MS + MARGIN_MS;
export const DOUBLE_CLICK_SETTLED_MS = DOUBLE_CLICK_SETTLE_MS + MARGIN_MS;

const PLAYER: BrowserContextOptions = {
  viewport: { width: 390, height: 844 },
  reducedMotion: 'reduce',
};

// These buttons take the same place one after the other.
const MAIN_BUTTONS: readonly string[] = ['Arm buzzer', 'End question', 'Play again'];
const lastPressed = new WeakMap<Page, string>();

const contexts: BrowserContext[] = [];

export async function closeContexts(): Promise<void> {
  await Promise.all(contexts.splice(0).map((context) => context.close()));
}

export async function openContext(
  browser: Browser,
  options: BrowserContextOptions,
): Promise<BrowserContext> {
  const context = await browser.newContext(options);
  contexts.push(context);
  return context;
}

export async function roomCode(host: Page): Promise<string> {
  const code = host.getByRole('img', { name: /^Room code/ });
  await expect(code).toHaveText(ROOM_CODE);
  return (await code.textContent()) ?? '';
}

export async function hostRoom(
  browser: Browser,
  options: BrowserContextOptions,
  { fakeClock = false }: { readonly fakeClock?: boolean } = {},
): Promise<{ readonly host: Page; readonly code: string }> {
  const context = await openContext(browser, { reducedMotion: 'reduce', ...options });
  const host = await context.newPage();
  if (fakeClock) await host.clock.install();
  await host.goto('./');
  await host.getByRole('button', { name: 'Host a game' }).click();
  await host.getByRole('button', { name: 'Open room' }).click();
  return { host, code: await roomCode(host) };
}

async function fillJoinForm(context: BrowserContext, code: string, name: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`./join?code=${code}`);
  await page.getByLabel('Your name').fill(name);
  return page;
}

async function submitJoinForm(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Join room' }).click();
  await expect(buzzButton(page)).toBeVisible();
}

// One player on a device of their own.
export async function joinPlayer(
  browser: Browser,
  code: string,
  name: string,
  options: BrowserContextOptions = {},
): Promise<Page> {
  const context = await openContext(browser, { ...PLAYER, ...options });
  const page = await fillJoinForm(context, code, name);
  await submitJoinForm(page);
  return page;
}

// Several players in one browser context, which is faster. The pages load together, but the players
// join one by one, because tests rely on the order.
export async function joinPlayers<const Names extends readonly string[]>(
  browser: Browser,
  code: string,
  names: Names,
  options: BrowserContextOptions = {},
): Promise<{ readonly [Index in keyof Names]: Page }> {
  const context = await openContext(browser, { ...PLAYER, ...options });
  const pages = await Promise.all(names.map((name) => fillJoinForm(context, code, name)));
  for (const page of pages) await submitJoinForm(page);
  return pages as unknown as { readonly [Index in keyof Names]: Page };
}

export const buzzButton = (page: Page): Locator => page.getByRole('button', { name: 'Buzz' });
export const control = (host: Page, name: string): Locator =>
  host.getByRole('button', { name, exact: true });
export const status = (host: Page): Locator => host.getByRole('region', { name: 'Game status' });

export async function buzz(player: Page): Promise<void> {
  await expect(buzzButton(player)).toBeEnabled();
  await buzzButton(player).focus();
  await player.keyboard.press('Space');
}

export async function settle(host: Page, name: string): Promise<void> {
  await expect(control(host, name)).toBeEnabled();
  const isMainAgain =
    MAIN_BUTTONS.includes(name) && MAIN_BUTTONS.includes(lastPressed.get(host) ?? '');
  const isSlow = isMainAgain || name === 'End question' || name.startsWith('Press again');
  lastPressed.set(host, name);
  await host.waitForTimeout(isSlow ? DOUBLE_CLICK_SETTLED_MS : SETTLED_MS);
}

export async function press(host: Page, name: string): Promise<void> {
  await settle(host, name);
  await control(host, name).click();
}
