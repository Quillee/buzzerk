import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { press } from './game';
import {
  PHONE,
  buzzButton,
  closeOpenedPages,
  hostRoom,
  joinDirect,
  joinFromLanding,
  openPage,
  openPageIn,
  playerNames,
  playerRow,
} from './helpers';

// A refresh, a reconnect or a restored room takes seconds (heartbeat and retry timing), so every
// recovery wait gets this limit instead of the 5 second default.
const RECOVERY_TIMEOUT_MS = 20_000;

test.describe('recovery', () => {
  test.setTimeout(90_000);
  test.afterEach(closeOpenedPages);

  function roomCodeText(host: Page): Locator {
    return host.getByRole('img', { name: /^Room code/ });
  }

  function connectionNotice(page: Page): Locator {
    return page.getByRole('region', { name: 'Connection' });
  }

  function entryRow(page: Page, label: string, name: string): Locator {
    return page.getByRole('list', { name: label }).getByRole('listitem').filter({ hasText: name });
  }

  async function awaitBuzzable(player: Page): Promise<void> {
    await expect(buzzButton(player)).toBeEnabled({ timeout: RECOVERY_TIMEOUT_MS });
  }

  // Arm, let the named player buzz first, and judge it correct: that player ends with one point.
  async function scoreOnePoint(host: Page, player: Page): Promise<void> {
    await press(host, 'Arm buzzer');
    await awaitBuzzable(player);
    await buzzButton(player).tap();
    await expect(player.getByText("You're up!")).toBeVisible();
    await press(host, 'Correct');
    await expect(player.getByText('Your score: 1')).toBeVisible();
  }

  test('a player who refreshes in the lobby is back in the room without the join form', async ({
    browser,
  }) => {
    const { host, code } = await hostRoom(browser);
    const ada = await openPage(browser, PHONE);
    await joinFromLanding(ada, code, 'Ada');
    await expect(ada.getByText('Waiting for the host')).toBeVisible();
    await expect(playerNames(host)).toHaveCount(1);

    await ada.reload();

    await expect(ada.getByText('Waiting for the host')).toBeVisible({
      timeout: RECOVERY_TIMEOUT_MS,
    });
    await expect(ada.getByRole('button', { name: 'Join room' })).toHaveCount(0);
    await expect(playerNames(ada)).toHaveText(['Ada (you)']);
    await expect(playerNames(host)).toHaveCount(1);
    await expect(playerRow(host, 'Ada')).toHaveText('Ada');
  });

  test('a player who refreshes mid-game sees the game again with the same score', async ({
    browser,
  }) => {
    const { host, code } = await hostRoom(browser);
    const ada = await openPage(browser, PHONE);
    await joinFromLanding(ada, code, 'Ada');
    await expect(ada.getByText('Waiting for the host')).toBeVisible();
    await scoreOnePoint(host, ada);

    await ada.reload();

    await expect(ada.getByText('Your score: 1')).toBeVisible({ timeout: RECOVERY_TIMEOUT_MS });
    await expect(buzzButton(ada)).toBeVisible();
    await expect(entryRow(host, 'Standings', 'Ada')).toContainText('1 point');
  });

  test('a player whose page closes is offered their seat in a new page of the same browser', async ({
    browser,
  }) => {
    const { host, code } = await hostRoom(browser);
    const playerContext = await browser.newContext(PHONE);
    const ada = await openPageIn(playerContext);
    await joinFromLanding(ada, code, 'Ada');
    await expect(ada.getByText('Waiting for the host')).toBeVisible();
    await scoreOnePoint(host, ada);

    await ada.close({ runBeforeUnload: false });
    await expect(entryRow(host, 'Standings', 'Ada')).toContainText('away', {
      timeout: RECOVERY_TIMEOUT_MS,
    });

    const adaAgain = await openPageIn(playerContext);
    await adaAgain.goto(`./join?code=${code}`);
    const offer = adaAgain.getByRole('button', { name: 'Rejoin as Ada?' });
    await expect(offer).toBeVisible();
    await expect(entryRow(host, 'Standings', 'Ada')).toContainText('away');

    await offer.click();

    await expect(adaAgain.getByText('Your score: 1')).toBeVisible({
      timeout: RECOVERY_TIMEOUT_MS,
    });
    await expect(entryRow(host, 'Standings', 'Ada')).not.toContainText('away', {
      timeout: RECOVERY_TIMEOUT_MS,
    });
    await expect(entryRow(host, 'Standings', 'Ada')).toContainText('1 point');
  });

  test('a host who refreshes mid-game keeps the room code, scores, and both players', async ({
    browser,
  }) => {
    const { host, code } = await hostRoom(browser);
    const ada = await openPage(browser, PHONE);
    await joinFromLanding(ada, code, 'Ada');
    await expect(ada.getByText('Waiting for the host')).toBeVisible();
    const ben = await openPage(browser, PHONE);
    await joinDirect(ben, code, 'Ben');
    await expect(ben.getByText('Waiting for the host')).toBeVisible();
    await scoreOnePoint(host, ada);

    await host.reload();

    await expect(roomCodeText(host)).toHaveText(code, { timeout: RECOVERY_TIMEOUT_MS });
    await expect(entryRow(host, 'Standings', 'Ada')).toContainText('1 point', {
      timeout: RECOVERY_TIMEOUT_MS,
    });
    for (const player of [ada, ben]) {
      await expect(connectionNotice(player)).toHaveCount(0, { timeout: RECOVERY_TIMEOUT_MS });
      await expect(player.getByRole('button', { name: 'Join room' })).toHaveCount(0);
      await expect(buzzButton(player)).toBeVisible();
    }
    await expect(host.getByRole('button', { name: /Resume room/ })).toHaveCount(0);
    await expect(entryRow(host, 'Standings', 'Ben')).not.toContainText('away', {
      timeout: RECOVERY_TIMEOUT_MS,
    });
    await expect(ada.getByText('Your score: 1')).toBeVisible({ timeout: RECOVERY_TIMEOUT_MS });
    await expect(ben.getByText('Your score: 0')).toBeVisible({ timeout: RECOVERY_TIMEOUT_MS });
  });

  test('a host who refreshes while the buzzer is open must arm it again', async ({ browser }) => {
    const { host, code } = await hostRoom(browser);
    const ada = await openPage(browser, PHONE);
    await joinFromLanding(ada, code, 'Ada');
    await expect(ada.getByText('Waiting for the host')).toBeVisible();
    const ben = await openPage(browser, PHONE);
    await joinDirect(ben, code, 'Ben');
    await expect(ben.getByText('Waiting for the host')).toBeVisible();
    await press(host, 'Arm buzzer');
    await expect(host.getByText('Buzzer is open')).toBeVisible();
    await awaitBuzzable(ada);

    await host.reload();

    await expect(roomCodeText(host)).toHaveText(code, { timeout: RECOVERY_TIMEOUT_MS });
    await expect(host.getByText('Buzzer is open')).toHaveCount(0);
    await expect(host.getByRole('button', { name: 'Arm buzzer' })).toBeVisible();
    await expect(ada.getByText('Waiting for the host')).toBeVisible({
      timeout: RECOVERY_TIMEOUT_MS,
    });
    await expect(ben.getByText('Waiting for the host')).toBeVisible({
      timeout: RECOVERY_TIMEOUT_MS,
    });
    await expect(buzzButton(ada)).toBeDisabled();

    await press(host, 'Arm buzzer');
    await awaitBuzzable(ben);
    await buzzButton(ben).tap();
    await expect(ben.getByText("You're up!")).toBeVisible();
    await expect(ada.getByText('Ben buzzed first')).toBeVisible();
    await expect(host.getByRole('heading', { name: 'Ben', exact: true })).toBeVisible();
  });

  test('a host whose page closes is offered the saved room in a new page of the same browser', async ({
    browser,
  }) => {
    const { host, code } = await hostRoom(browser);
    const hostContext = host.context();
    const ada = await openPage(browser, PHONE);
    await joinFromLanding(ada, code, 'Ada');
    await expect(ada.getByText('Waiting for the host')).toBeVisible();
    await scoreOnePoint(host, ada);

    await host.close({ runBeforeUnload: false });
    const hostAgain = await openPageIn(hostContext);
    await hostAgain.goto('./host');
    const resume = hostAgain.getByRole('button', { name: `Resume room ${code}` });
    await expect(resume).toBeVisible({ timeout: RECOVERY_TIMEOUT_MS });

    await resume.click();

    await expect(roomCodeText(hostAgain)).toHaveText(code, { timeout: RECOVERY_TIMEOUT_MS });
    await expect(entryRow(hostAgain, 'Standings', 'Ada')).toContainText('1 point', {
      timeout: RECOVERY_TIMEOUT_MS,
    });
  });

  test('a second host tab is told the room is open elsewhere and the first room keeps working', async ({
    browser,
  }) => {
    const { host, code } = await hostRoom(browser);
    const ada = await openPage(browser, PHONE);
    await joinFromLanding(ada, code, 'Ada');
    await expect(ada.getByText('Waiting for the host')).toBeVisible();

    const secondHost = await openPageIn(host.context());
    await secondHost.goto('./host');

    await expect(secondHost.getByText(`Room ${code} is open in another tab.`)).toBeVisible({
      timeout: RECOVERY_TIMEOUT_MS,
    });
    await expect(secondHost.getByRole('button', { name: 'Start a new room' })).toBeVisible();
    await expect(secondHost.getByRole('button', { name: `Resume room ${code}` })).toHaveCount(0);

    await press(host, 'Arm buzzer');
    await awaitBuzzable(ada);
    await buzzButton(ada).tap();
    await expect(ada.getByText("You're up!")).toBeVisible();
    await expect(host.getByRole('heading', { name: 'Ada', exact: true })).toBeVisible();
  });

  test('the host removes an away player only after confirming, and cancelling keeps them', async ({
    browser,
  }) => {
    const { host, code } = await hostRoom(browser);
    const ada = await openPage(browser, PHONE);
    await joinFromLanding(ada, code, 'Ada');
    await expect(ada.getByText('Waiting for the host')).toBeVisible();
    const ben = await openPage(browser, PHONE);
    await joinDirect(ben, code, 'Ben');
    await expect(ben.getByText('Waiting for the host')).toBeVisible();
    await expect(playerNames(host)).toHaveCount(2);

    await ada.close({ runBeforeUnload: false });
    await expect(playerRow(host, 'Ada')).toContainText('away', {
      timeout: RECOVERY_TIMEOUT_MS,
    });

    await playerRow(host, 'Ada').getByRole('button', { name: 'Remove Ada' }).click();
    await expect(host.getByRole('group', { name: 'Remove Ada?' })).toBeVisible();
    await host.getByRole('button', { name: 'Cancel removing Ada' }).click();

    await expect(host.getByRole('group', { name: 'Remove Ada?' })).toHaveCount(0);
    await expect(playerNames(host)).toHaveCount(2);
    await expect(playerRow(host, 'Ada')).toContainText('away');

    await playerRow(host, 'Ada').getByRole('button', { name: 'Remove Ada' }).click();
    await host.getByRole('button', { name: 'Yes, remove Ada' }).click();

    await expect(playerRow(host, 'Ada')).toHaveCount(0);
    await expect(playerNames(host)).toHaveText(['Ben']);
  });

  test('a player who leaves on purpose is not offered their seat again', async ({ browser }) => {
    const { host, code } = await hostRoom(browser);
    const playerContext: BrowserContext = await browser.newContext(PHONE);
    const ada = await openPageIn(playerContext);
    await joinFromLanding(ada, code, 'Ada');
    await expect(ada.getByText('Waiting for the host')).toBeVisible();

    await host.goto('./');
    await expect(connectionNotice(ada)).toBeVisible({ timeout: RECOVERY_TIMEOUT_MS });
    await ada.getByRole('button', { name: 'Leave' }).click();

    await expect(ada.getByRole('heading', { name: 'Join a game' })).toBeVisible();

    const adaLater = await openPageIn(playerContext);
    await adaLater.goto(`./join?code=${code}`);
    await expect(adaLater.getByRole('button', { name: 'Join room' })).toBeVisible();
    await expect(adaLater.getByRole('button', { name: /^Rejoin as/ })).toHaveCount(0);
  });
});
