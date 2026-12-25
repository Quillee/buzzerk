import { expect, test, type BrowserContext } from '@playwright/test';
import { press } from './game';
import {
  PHONE,
  RECOVERY_TIMEOUT_MS,
  awaitBuzzable,
  buzzButton,
  closeOpenedPages,
  connectionNotice,
  hostRoom,
  joinDirect,
  joinFromLanding,
  openPage,
  openPageIn,
  playerNames,
  playerRow,
  roomCodeText,
  scoreOnePoint,
  standingsRow,
} from './helpers';

// The grace period is two minutes (RECONNECT_GRACE_MS); this moves the fake clock just past it.
const GRACE_PERIOD_PAST_END = '02:05';

test.describe('recovery', () => {
  test.setTimeout(90_000);
  test.afterEach(closeOpenedPages);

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
    await expect(buzzButton(ada)).toBeDisabled();
    await expect(standingsRow(host, 'Ada')).toContainText('1 point');
  });

  test('a player who refreshes after buzzing and winning still has the buzz before the host judges', async ({
    browser,
  }) => {
    const { host, code } = await hostRoom(browser);
    const ada = await openPage(browser, PHONE);
    await joinFromLanding(ada, code, 'Ada');
    await expect(ada.getByText('Waiting for the host')).toBeVisible();
    await press(host, 'Arm buzzer');
    await awaitBuzzable(ada);
    await buzzButton(ada).tap();
    await expect(ada.getByText("You're up!")).toBeVisible();
    await expect(host.getByRole('heading', { name: 'Ada', exact: true })).toBeVisible();

    await ada.reload();

    await expect(ada.getByText("You're up!")).toBeVisible({ timeout: RECOVERY_TIMEOUT_MS });
    await expect(host.getByRole('heading', { name: 'Ada', exact: true })).toBeVisible();
    await press(host, 'Correct');
    await expect(ada.getByText('Your score: 1')).toBeVisible({ timeout: RECOVERY_TIMEOUT_MS });
    await expect(standingsRow(host, 'Ada')).toContainText('1 point');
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
    await expect(standingsRow(host, 'Ada')).toContainText('Away', {
      timeout: RECOVERY_TIMEOUT_MS,
    });

    const adaAgain = await openPageIn(playerContext);
    await adaAgain.goto(`./join?code=${code}`);
    const offer = adaAgain.getByRole('button', { name: 'Rejoin as Ada?' });
    await expect(offer).toBeVisible();
    await expect(standingsRow(host, 'Ada')).toContainText('Away');

    await offer.click();

    await expect(adaAgain.getByText('Your score: 1')).toBeVisible({
      timeout: RECOVERY_TIMEOUT_MS,
    });
    await expect(standingsRow(host, 'Ada')).toContainText('Ada');
    await expect(standingsRow(host, 'Ada')).not.toContainText('Away', {
      timeout: RECOVERY_TIMEOUT_MS,
    });
    await expect(standingsRow(host, 'Ada')).toContainText('1 point');
  });

  test('the same seat open in two tabs leaves one tab seated and the other stopped', async ({
    browser,
  }) => {
    const { host, code } = await hostRoom(browser);
    const playerContext = await browser.newContext(PHONE);
    const ada = await openPageIn(playerContext);
    await joinFromLanding(ada, code, 'Ada');
    await expect(ada.getByText('Waiting for the host')).toBeVisible();

    const adaSecondTab = await openPageIn(playerContext);
    await adaSecondTab.goto(`./join?code=${code}`);
    await adaSecondTab.getByRole('button', { name: 'Rejoin as Ada?' }).click();

    await expect(adaSecondTab.getByText('Waiting for the host')).toBeVisible({
      timeout: RECOVERY_TIMEOUT_MS,
    });
    await expect(ada.getByRole('heading', { name: 'Playing in another tab' })).toBeVisible({
      timeout: RECOVERY_TIMEOUT_MS,
    });
    await expect(
      ada.getByText("You're playing in another tab. Use that one, or leave this page."),
    ).toBeVisible();
    await expect(playerNames(host)).toHaveText(['Ada']);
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
    await expect(standingsRow(host, 'Ada')).toContainText('1 point', {
      timeout: RECOVERY_TIMEOUT_MS,
    });
    await expect(host.getByRole('button', { name: /Resume room/ })).toHaveCount(0);
    await expect(ada.getByText('Your score: 1')).toBeVisible({ timeout: RECOVERY_TIMEOUT_MS });
    await expect(ben.getByText('Your score: 0')).toBeVisible({ timeout: RECOVERY_TIMEOUT_MS });
    await expect(standingsRow(host, 'Ben')).toContainText('Ben');
    await expect(standingsRow(host, 'Ben')).not.toContainText('Away');

    await press(host, 'Arm buzzer');
    await awaitBuzzable(ada);
    await awaitBuzzable(ben);
    for (const player of [ada, ben]) {
      await expect(connectionNotice(player)).toHaveCount(0);
      await expect(player.getByRole('button', { name: 'Join room' })).toHaveCount(0);
    }
    await buzzButton(ada).tap();
    await expect(ada.getByText("You're up!")).toBeVisible();
    await expect(ben.getByText('Ada buzzed first')).toBeVisible();
    await expect(host.getByRole('heading', { name: 'Ada', exact: true })).toBeVisible();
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

  test('a player locked out before a host refresh stays locked out after the host arms again', async ({
    browser,
  }) => {
    const { host, code } = await hostRoom(browser);
    const ada = await openPage(browser, PHONE);
    await joinFromLanding(ada, code, 'Ada');
    await expect(ada.getByText('Waiting for the host')).toBeVisible();
    const ben = await openPage(browser, PHONE);
    await joinDirect(ben, code, 'Ben');
    await expect(ben.getByText('Waiting for the host')).toBeVisible();
    await press(host, 'Arm buzzer');
    await awaitBuzzable(ada);
    await buzzButton(ada).tap();
    await expect(ada.getByText("You're up!")).toBeVisible();
    await press(host, 'Incorrect');
    await expect(ada.getByText('Locked out for this question')).toBeVisible();
    await awaitBuzzable(ben);

    await host.reload();

    await expect(roomCodeText(host)).toHaveText(code, { timeout: RECOVERY_TIMEOUT_MS });
    await expect(host.getByText('Buzzer is open')).toHaveCount(0);

    await press(host, 'Arm buzzer');
    await awaitBuzzable(ben);
    await expect(buzzButton(ada)).toBeDisabled();
    await expect(ada.getByText('Locked out for this question')).toBeVisible();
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
    await expect(standingsRow(hostAgain, 'Ada')).toContainText('1 point', {
      timeout: RECOVERY_TIMEOUT_MS,
    });
    await expect(ada.getByText('Your score: 1')).toBeVisible({ timeout: RECOVERY_TIMEOUT_MS });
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
    await expect(playerRow(host, 'Ada')).toContainText('Away', {
      timeout: RECOVERY_TIMEOUT_MS,
    });

    await playerRow(host, 'Ada').getByRole('button', { name: 'Remove Ada' }).click();
    await expect(host.getByRole('group', { name: 'Remove Ada?' })).toBeVisible();
    await host.getByRole('button', { name: 'Cancel removing Ada' }).click();

    await expect(host.getByRole('group', { name: 'Remove Ada?' })).toHaveCount(0);
    await expect(playerNames(host)).toHaveCount(2);
    await expect(playerRow(host, 'Ada')).toContainText('Away');

    await playerRow(host, 'Ada').getByRole('button', { name: 'Remove Ada' }).click();
    await host.getByRole('button', { name: 'Yes, remove Ada' }).click();

    await expect(playerRow(host, 'Ada')).toHaveCount(0);
    await expect(playerNames(host)).toHaveText(['Ben']);

    const newAda = await openPage(browser, PHONE);
    await joinDirect(newAda, code, 'Ada');
    await expect(newAda.getByText('Waiting for the host')).toBeVisible({
      timeout: RECOVERY_TIMEOUT_MS,
    });
    await expect(playerNames(host)).toHaveText(['Ben', 'Ada']);
  });

  test('a removed player who opens the join link is told the seat is gone', async ({ browser }) => {
    const { host, code } = await hostRoom(browser);
    const playerContext: BrowserContext = await browser.newContext(PHONE);
    const ada = await openPageIn(playerContext);
    await joinFromLanding(ada, code, 'Ada');
    await expect(ada.getByText('Waiting for the host')).toBeVisible();
    const ben = await openPage(browser, PHONE);
    await joinDirect(ben, code, 'Ben');
    await expect(ben.getByText('Waiting for the host')).toBeVisible();
    await expect(playerNames(host)).toHaveCount(2);

    await ada.close({ runBeforeUnload: false });
    await expect(playerRow(host, 'Ada')).toContainText('Away', {
      timeout: RECOVERY_TIMEOUT_MS,
    });
    await playerRow(host, 'Ada').getByRole('button', { name: 'Remove Ada' }).click();
    await host.getByRole('button', { name: 'Yes, remove Ada' }).click();
    await expect(playerNames(host)).toHaveText(['Ben']);

    const adaAgain = await openPageIn(playerContext);
    await adaAgain.goto(`./join?code=${code}`);
    await adaAgain.getByRole('button', { name: 'Rejoin as Ada?' }).click();

    await expect(adaAgain.getByRole('heading', { name: 'Your seat is gone' })).toBeVisible({
      timeout: RECOVERY_TIMEOUT_MS,
    });
    await expect(
      adaAgain.getByText('The host removed your place in this room. Join again to play.'),
    ).toBeVisible();
    await expect(playerNames(host)).toHaveText(['Ben']);
  });

  test('a player waiting for an away host is told the room closed after the grace period', async ({
    browser,
  }) => {
    const { host, code } = await hostRoom(browser);
    const playerContext = await browser.newContext(PHONE);
    const ada = await openPageIn(playerContext);
    await ada.clock.install();
    await joinFromLanding(ada, code, 'Ada');
    await expect(ada.getByText('Waiting for the host')).toBeVisible();

    await host.close({ runBeforeUnload: false });
    await expect(ada.getByText('The room is waiting for the host to come back.')).toBeVisible({
      timeout: RECOVERY_TIMEOUT_MS,
    });
    await expect(ada.getByText(/seconds? left/)).toBeVisible();

    await ada.clock.fastForward(GRACE_PERIOD_PAST_END);

    await expect(ada.getByRole('heading', { name: 'Room closed' })).toBeVisible({
      timeout: RECOVERY_TIMEOUT_MS,
    });
    await expect(ada.getByRole('button', { name: 'Try again' })).toBeVisible();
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
