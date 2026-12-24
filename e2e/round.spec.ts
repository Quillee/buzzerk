import {
  expect,
  test,
  type Browser,
  type BrowserContextOptions,
  type Locator,
  type Page,
} from '@playwright/test';
import { press } from './game';

// The armed buzzer breathes forever, and Playwright never sees it as stable enough to tap.
// Reduced motion removes that animation; the screens spec covers the animation itself.
const PHONE: BrowserContextOptions = {
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  reducedMotion: 'reduce',
};
const ROOM_CODE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/;
const DISCONNECT_NOTICE_MS = 5_000;
const JOIN_RESULT_TIMEOUT_MS = 15_000;

const openedPages: Page[] = [];

test.afterEach(async () => {
  await Promise.all(openedPages.splice(0).map((page) => page.context().close()));
});

async function openPage(browser: Browser, options: BrowserContextOptions = {}): Promise<Page> {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  openedPages.push(page);
  return page;
}

async function hostRoom(browser: Browser): Promise<{ host: Page; code: string }> {
  const host = await openPage(browser);
  await host.goto('./');
  await host.getByRole('button', { name: 'Host a game' }).click();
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

function playerNames(page: Page): Locator {
  return page.getByRole('list', { name: 'Players' }).getByRole('listitem');
}

function playerRow(page: Page, name: string): Locator {
  return playerNames(page).filter({ hasText: name });
}

function buzzButton(page: Page): Locator {
  return page.getByRole('button', { name: 'Buzz' });
}

test.describe('round', () => {
  test('two players join, one buzzes first, the host resets, and a second round is won', async ({
    browser,
  }) => {
    test.setTimeout(60_000);
    const { host, code } = await hostRoom(browser);
    const ada = await openPage(browser, PHONE);
    await joinFromLanding(ada, code, 'Ada');
    await expect(ada.getByText('Waiting for the host')).toBeVisible();
    const ben = await openPage(browser, PHONE);
    await joinDirect(ben, code, 'Ben');
    await expect(ben.getByText('Waiting for the host')).toBeVisible();

    await expect(host.getByText('2 of 12 players')).toBeVisible();
    await expect(playerNames(host)).toHaveText(['Ada', 'Ben']);
    await expect(playerNames(ada)).toHaveText(['Ada (you)', 'Ben']);
    await expect(playerNames(ben)).toHaveText(['Ada', 'Ben (you)']);
    await expect(buzzButton(ada)).toBeDisabled();
    await expect(buzzButton(ben)).toBeDisabled();

    await host.getByRole('button', { name: 'Arm buzzer' }).click();
    await expect(host.getByText('Buzzer is open')).toBeVisible();
    await expect(ada.getByText('Buzzer is open')).toBeVisible();
    await expect(ben.getByText('Buzzer is open')).toBeVisible();
    await expect(buzzButton(ada)).toBeEnabled();
    await expect(buzzButton(ben)).toBeEnabled();

    await buzzButton(ada).tap();
    await expect(ada.getByText("You're up!")).toBeVisible();
    await expect(ben.getByText('Ada buzzed first')).toBeVisible();
    await expect(host.getByRole('heading', { name: 'Ada', exact: true })).toBeVisible();
    await expect(buzzButton(ada)).toBeDisabled();
    await expect(buzzButton(ben)).toBeDisabled();

    await press(host, 'End question');
    await expect(ada.getByText('Question ended')).toBeVisible();
    await expect(ben.getByText('Question ended')).toBeVisible();
    await expect(ada.getByText('Waiting for the host')).toBeVisible();
    await expect(ben.getByText('Waiting for the host')).toBeVisible();
    await expect(host.getByRole('button', { name: 'Arm buzzer' })).toBeVisible();

    await press(host, 'Arm buzzer');
    await expect(buzzButton(ben)).toBeEnabled();
    await buzzButton(ben).tap();
    await expect(ben.getByText("You're up!")).toBeVisible();
    await expect(ada.getByText('Ben buzzed first')).toBeVisible();
    await expect(host.getByRole('heading', { name: 'Ben', exact: true })).toBeVisible();
  });

  test('a wrong room code shows the not-found message and keeps the typed name', async ({
    browser,
  }) => {
    const player = await openPage(browser, PHONE);
    await player.goto('./');
    await player.getByRole('button', { name: 'Join a game' }).click();

    await submitJoin(player, 'ZZZZ', 'Cy');

    await expect(player.getByRole('alert')).toHaveText(
      'No room with that code. Check the code and try again.',
      { timeout: JOIN_RESULT_TIMEOUT_MS },
    );
    await expect(player.getByLabel('Your name')).toHaveValue('Cy');
  });

  test('a duplicate name is rejected, then another name works on the same page', async ({
    browser,
  }) => {
    const { host, code } = await hostRoom(browser);
    const ada = await openPage(browser, PHONE);
    await joinFromLanding(ada, code, 'Ada');
    await expect(ada.getByText('Waiting for the host')).toBeVisible();
    const ben = await openPage(browser, PHONE);
    await ben.goto('./');
    await ben.getByRole('button', { name: 'Join a game' }).click();

    await submitJoin(ben, code, 'ada');

    await expect(ben.getByRole('alert')).toHaveText('That name is taken in this room');
    await ben.getByLabel('Your name').fill('Ben');
    await ben.getByRole('button', { name: 'Join room' }).click();
    await expect(ben.getByText('Waiting for the host')).toBeVisible();
    await expect(playerNames(host)).toHaveText(['Ada', 'Ben']);
  });

  test('a player closing their tab stays on the host list, marked away with a Remove button', async ({
    browser,
  }) => {
    const { host, code } = await hostRoom(browser);
    const ada = await openPage(browser, PHONE);
    await joinFromLanding(ada, code, 'Ada');
    await expect(ada.getByText('Waiting for the host')).toBeVisible();
    const ben = await openPage(browser, PHONE);
    await joinDirect(ben, code, 'Ben');
    await expect(ben.getByText('Waiting for the host')).toBeVisible();
    await expect(playerNames(host)).toHaveText(['Ada', 'Ben']);

    await ada.close({ runBeforeUnload: false });
    await host.waitForTimeout(DISCONNECT_NOTICE_MS);

    await expect(playerNames(host)).toHaveCount(2);
    await expect(playerNames(host)).toContainText(['Ada', 'Ben']);
    await expect(playerRow(host, 'Ada')).toContainText('away');
    await expect(playerRow(host, 'Ada').getByRole('button', { name: 'Remove Ada' })).toBeVisible();
    await expect(playerRow(host, 'Ben')).not.toContainText('away');
    await expect(playerRow(host, 'Ben').getByRole('button')).toHaveCount(0);
  });

  test('the host navigating away shows players Host is away with a countdown', async ({
    browser,
  }) => {
    const { host, code } = await hostRoom(browser);
    const ada = await openPage(browser, PHONE);
    await joinFromLanding(ada, code, 'Ada');
    await expect(ada.getByText('Waiting for the host')).toBeVisible();
    const ben = await openPage(browser, PHONE);
    await joinDirect(ben, code, 'Ben');
    await expect(ben.getByText('Waiting for the host')).toBeVisible();

    await host.goto('./');

    for (const player of [ada, ben]) {
      const notice = player.getByRole('region', { name: 'Connection' });
      await expect(notice).toContainText('Host is away', { timeout: 20_000 });
      await expect(notice).toContainText('seconds left');
      await expect(player.getByRole('button', { name: 'Buzz' })).toHaveAttribute(
        'aria-disabled',
        'true',
      );
    }
  });

  test('pressing Space on the focused Buzz button wins the armed round', async ({ browser }) => {
    const { host, code } = await hostRoom(browser);
    const ada = await openPage(browser, PHONE);
    await joinFromLanding(ada, code, 'Ada');
    await expect(ada.getByText('Waiting for the host')).toBeVisible();
    const ben = await openPage(browser, PHONE);
    await joinDirect(ben, code, 'Ben');
    await expect(ben.getByText('Waiting for the host')).toBeVisible();
    await host.getByRole('button', { name: 'Arm buzzer' }).click();
    await expect(buzzButton(ada)).toBeEnabled();

    await buzzButton(ada).focus();
    await expect(buzzButton(ada)).toBeFocused();
    await ada.keyboard.press('Space');

    await expect(ada.getByText("You're up!")).toBeVisible();
    await expect(ben.getByText('Ada buzzed first')).toBeVisible();
  });

  test('a keyboard player joins and wins two rounds without pressing Tab between them', async ({
    browser,
  }) => {
    const { host, code } = await hostRoom(browser);
    const ada = await openPage(browser);
    await ada.goto('./');
    await expect(ada.getByRole('heading', { name: 'Buzzerk' })).toBeVisible();
    await ada.keyboard.press('Tab');
    await ada.keyboard.press('Tab');
    await ada.keyboard.press('Enter');
    await expect(ada.getByRole('heading', { name: 'Join a game' })).toBeFocused();
    await ada.keyboard.press('Tab');
    await ada.keyboard.type(code);
    await ada.keyboard.press('Tab');
    await ada.keyboard.type('Ada');
    await ada.keyboard.press('Enter');
    await expect(ada.getByText('Waiting for the host')).toBeVisible();
    await expect(ada.getByRole('heading', { level: 1 })).toBeFocused();

    for (const key of ['Space', 'Enter']) {
      await press(host, 'Arm buzzer');
      await expect(buzzButton(ada)).toBeFocused();
      await expect(buzzButton(ada)).toBeEnabled();
      await ada.keyboard.press(key);
      await expect(ada.getByText("You're up!")).toBeVisible();
      await expect(buzzButton(ada)).toBeFocused();
      await press(host, 'End question');
      await expect(ada.getByText('Waiting for the host')).toBeVisible();
    }
  });
});
