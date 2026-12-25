import { expect, test, type Page } from '@playwright/test';
import { awaitBuzzable, PHONE, RECOVERY_TIMEOUT_MS } from './helpers';
import { buzz, buzzButton, closeContexts, hostRoom, press, roomCode } from './game';
import {
  expectContexts,
  expectCues,
  LOCK_OUT,
  recordedContext,
  recordedHost,
  recordedPlayer,
  unlockSound,
  type Cue,
} from './recording';

test.afterEach(closeContexts);

const ROUND: readonly Cue[] = ['buzzerOpen', 'buzzWon', 'correct'];

// One question that Ada wins at 1x. The score she should show afterwards is passed in, so a round
// only counts as finished once her page shows it.
async function playRound(host: Page, ada: Page, scoreAfter: number): Promise<void> {
  await press(host, 'Arm buzzer');
  await awaitBuzzable(ada);
  await buzz(ada);
  await expect(ada.getByText("You're up!")).toBeVisible();
  await press(host, 'Correct');
  await expect(ada.getByText(`Your score: ${scoreAfter}`)).toBeVisible({
    timeout: RECOVERY_TIMEOUT_MS,
  });
}

test('muting a player stops its cues, the mute survives a reload, and unmuting plays them again', async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const { host, code } = await hostRoom(browser, { viewport: { width: 1280, height: 720 } });
  const ada = await recordedPlayer(browser, code, 'Ada');

  await playRound(host, ada, 1);
  await expectCues(ada, ROUND);

  await ada.getByRole('button', { name: 'Sound on' }).click();
  await expect(ada.getByRole('button', { name: 'Sound off' })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await playRound(host, ada, 2);
  await expectCues(ada, ROUND);

  await ada.reload();
  await expect(ada.getByRole('button', { name: 'Sound off' })).toHaveAttribute(
    'aria-pressed',
    'false',
    { timeout: RECOVERY_TIMEOUT_MS },
  );
  // The reload drops the unlock, so the page is unlocked again before the muted round. Then only
  // the mute can silence it.
  await unlockSound(ada);
  await playRound(host, ada, 3);
  await expectCues(ada, []);

  await ada.getByRole('button', { name: 'Sound off' }).click();
  await expect(ada.getByRole('button', { name: 'Sound on' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await playRound(host, ada, 4);
  await expectCues(ada, ROUND);
});

test('no tone is scheduled before the first click, and tones play after it', async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const hostContext = await recordedContext(browser, { viewport: { width: 1280, height: 720 } });
  const host = await hostContext.newPage();
  await host.goto('./');
  await expect(host.getByRole('button', { name: 'Host a game' })).toBeVisible();
  await expectContexts(host, 0);
  await expectCues(host, []);

  await host.getByRole('button', { name: 'Host a game' }).click();
  await host.getByRole('button', { name: 'Open room' }).click();
  const code = await roomCode(host);
  await expectContexts(host, 1);
  await expectCues(host, []);

  const playerContext = await recordedContext(browser, PHONE);
  const ada = await playerContext.newPage();
  await ada.goto(`./join?code=${code}`);
  await ada.getByLabel('Your name').fill('Ada');
  await expectContexts(ada, 0);
  await expectCues(ada, []);
  await ada.getByRole('button', { name: 'Join room' }).click();
  await expect(buzzButton(ada)).toBeVisible();
  await expectContexts(ada, 1);
  await expectCues(ada, []);

  await press(host, 'Arm buzzer');
  await expectCues(host, ['buzzerOpen']);
  await expectCues(ada, ['buzzerOpen']);
});

test('the first click after a host reload plays its own cue', async ({ browser }) => {
  test.setTimeout(90_000);
  const { host, code } = await recordedHost(browser, LOCK_OUT);
  const ada = await recordedPlayer(browser, code, 'Ada');
  await press(host, 'Arm buzzer');
  await awaitBuzzable(ada);
  await buzz(ada);
  await expect(ada.getByText("You're up!")).toBeVisible();

  await host.reload();
  await expect(host.getByRole('button', { name: 'Correct', exact: true })).toBeVisible({
    timeout: RECOVERY_TIMEOUT_MS,
  });
  await host.getByRole('button', { name: 'Correct', exact: true }).click();

  await expectCues(host, ['correct']);
});
