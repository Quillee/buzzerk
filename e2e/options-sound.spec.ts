import { expect, test } from '@playwright/test';
import { RECOVERY_TIMEOUT_MS, roomCodeText } from './helpers';
import {
  buzz,
  buzzButton,
  closeContexts,
  control,
  DOUBLE_CLICK_SETTLED_MS,
  joinPlayer,
  press,
  status,
} from './game';
import {
  END_QUESTION,
  endGame,
  expectCues,
  expectText,
  expectWinner,
  LOCK_OUT,
  recordedHost,
  recordedPlayer,
  rows,
  settleSounds,
  type Cue,
} from './recording';

const FULL_GAME_TIMEOUT_MS = 90_000;

test.afterEach(closeContexts);

// Ada wins the first question, Ben's wrong answer re-opens the buzzer, then Ada wins the second.
// Both rules make this exact sequence, so one list covers both games.
const GAME_CUES: readonly Cue[] = [
  'buzzerOpen',
  'buzzWon',
  'correct',
  'buzzerOpen',
  'buzzWon',
  'wrong',
  'buzzerOpen',
  'buzzWon',
  'correct',
  'gameOver',
];

test('a full game under lock out and re-open: multipliers, a re-buzz, a score edit and game over', async ({
  browser,
}) => {
  test.setTimeout(FULL_GAME_TIMEOUT_MS);
  const { host, code } = await recordedHost(browser, LOCK_OUT);
  const ada = await recordedPlayer(browser, code, 'Ada');
  const ben = await recordedPlayer(browser, code, 'Ben');

  await test.step('a 2x correct answer scores two points', async () => {
    await press(host, 'Arm buzzer');
    await expectText([ada, ben], 'Buzzer is open');
    await buzz(ada);
    await expectWinner(host, 'Ada');
    await host.getByRole('radio', { name: '2x' }).check({ force: true });
    await press(host, 'Correct 2x');
    await expectText([ada, ben], 'Ada answered correctly: +2 points');
    await expect(ada.getByText('Your score: 2')).toBeVisible();
    await expect(rows(host, 'Standings')).toHaveText(['1Ada2 points', '2Ben0 points']);
  });

  await test.step('a wrong answer locks Ben out, re-opens the buzzer for Ada, and resets the chip', async () => {
    await press(host, 'Arm buzzer');
    await buzz(ben);
    await expectWinner(host, 'Ben');
    await host.getByRole('radio', { name: '2x' }).check({ force: true });
    await press(host, 'Incorrect');
    await expectText([ben], 'Locked out for this question');
    await expectText([ada], 'Buzzer is open');
    await expect(buzzButton(ben)).toBeDisabled();
    await expect(rows(host, 'Standings')).toHaveText(['1Ada2 points', '2BenLocked out0 points']);

    await buzz(ada);
    await expectWinner(host, 'Ada');
    await expect(host.getByRole('radio', { name: '1x' })).toBeChecked();
    await host.getByRole('radio', { name: '3x' }).check({ force: true });
    await press(host, 'Correct 3x');
    await expectText([ada, ben], 'Ada answered correctly: +3 points');
    await expect(ada.getByText('Your score: 5')).toBeVisible();
  });

  await test.step('the host edits Ada to 6 between questions', async () => {
    await host.getByRole('button', { name: /^Ada, \d+ points?, edit score$/ }).click();
    await host.getByRole('textbox', { name: "Ada's score" }).fill('6');
    await host.waitForTimeout(DOUBLE_CLICK_SETTLED_MS);
    await control(host, "Set Ada's score").click();
    await expect(ada.getByText('Your score: 6')).toBeVisible();
    await expect(rows(ben, 'Standings')).toHaveText(['1Ada6 points', '2BenYou0 points']);
    await expect(rows(host, 'Standings')).toHaveText(['1Ada6 points', '2Ben0 points']);
  });

  await test.step('game over shows the winner and the final standings on every screen', async () => {
    await endGame(host, ada, ben);
    await expect(rows(host, 'Final standings')).toHaveText(['1Ada6 points', '2Ben0 points']);
    await expect(rows(ada, 'Final standings')).toHaveText(['1AdaYou6 points', '2Ben0 points']);
    await expect(rows(ben, 'Final standings')).toHaveText(['1Ada6 points', '2BenYou0 points']);
  });

  await settleSounds(ben);
  await expectCues(host, GAME_CUES);
  await expectCues(ada, GAME_CUES);
  await expectCues(ben, GAME_CUES);
});

test('a full game under wrong answer ends the question: nobody else buzzes and the score edit holds', async ({
  browser,
}) => {
  test.setTimeout(FULL_GAME_TIMEOUT_MS);
  const { host, code } = await recordedHost(browser, END_QUESTION);
  const ada = await recordedPlayer(browser, code, 'Ada');
  const ben = await recordedPlayer(browser, code, 'Ben');

  await test.step('a 2x correct answer scores two points', async () => {
    await press(host, 'Arm buzzer');
    await buzz(ada);
    await expectWinner(host, 'Ada');
    await host.getByRole('radio', { name: '2x' }).check({ force: true });
    await press(host, 'Correct 2x');
    await expectText([ada, ben], 'Ada answered correctly: +2 points');
    await expect(rows(host, 'Standings')).toHaveText(['1Ada2 points', '2Ben0 points']);
  });

  await test.step('a wrong answer ends the question and nobody else may buzz', async () => {
    await press(host, 'Arm buzzer');
    await buzz(ben);
    await expectWinner(host, 'Ben');
    await press(host, 'Incorrect');

    await expect(control(host, 'End question')).toHaveCount(0);
    await expect(control(host, 'Undo')).toBeEnabled();
    await expect(status(host)).toContainText('Nobody else can buzz');
    await expect(buzzButton(ada)).toBeDisabled();
    await expect(buzzButton(ben)).toBeDisabled();
    await expect(ada.getByText('Your score: 2')).toBeVisible();
  });

  await test.step('the host arms again, Ada wins at 3x, and the score is edited', async () => {
    await press(host, 'Arm buzzer');
    await buzz(ada);
    await expectWinner(host, 'Ada');
    await expect(host.getByRole('radio', { name: '1x' })).toBeChecked();
    await host.getByRole('radio', { name: '3x' }).check({ force: true });
    await press(host, 'Correct 3x');
    await expectText([ada, ben], 'Ada answered correctly: +3 points');
    await expect(rows(host, 'Standings')).toHaveText(['1Ada5 points', '2Ben0 points']);

    await host.getByRole('button', { name: /^Ada, \d+ points?, edit score$/ }).click();
    await host.getByRole('textbox', { name: "Ada's score" }).fill('6');
    await host.waitForTimeout(DOUBLE_CLICK_SETTLED_MS);
    await control(host, "Set Ada's score").click();
    await expect(ada.getByText('Your score: 6')).toBeVisible();
  });

  await test.step('game over shows the final standings', async () => {
    await endGame(host, ada, ben);
    await expect(rows(host, 'Final standings')).toHaveText(['1Ada6 points', '2Ben0 points']);
    await expect(rows(ben, 'Final standings')).toHaveText(['1Ada6 points', '2BenYou0 points']);
  });

  await settleSounds(ben);
  await expectCues(host, GAME_CUES);
  await expectCues(ada, GAME_CUES);
  await expectCues(ben, GAME_CUES);
});

test('a host refresh mid-question keeps the rule, drops the chip to 1x and replays no cue', async ({
  browser,
}) => {
  test.setTimeout(FULL_GAME_TIMEOUT_MS);
  const { host, code } = await recordedHost(browser, END_QUESTION);
  const ada = await joinPlayer(browser, code, 'Ada');
  await joinPlayer(browser, code, 'Ben');

  await press(host, 'Arm buzzer');
  await buzz(ada);
  await expectWinner(host, 'Ada');
  await host.getByRole('radio', { name: '3x' }).check({ force: true });
  await expectCues(host, ['buzzerOpen', 'buzzWon']);

  await host.reload();

  await expect(roomCodeText(host)).toHaveText(code, { timeout: RECOVERY_TIMEOUT_MS });
  await expect(
    host.getByText('Wrong answer ends the question: nobody else gets a turn.', { exact: true }),
  ).toBeVisible();
  await expectWinner(host, 'Ada');
  await expect(host.getByRole('radio', { name: '1x' })).toBeChecked();
  await expect(host.getByRole('radio', { name: '3x' })).not.toBeChecked();
  await settleSounds(host);
  await expectCues(host, []);

  // Sound unlocks on a tap, and a chip tap is one. Tapping 2x then 1x leaves 1x chosen.
  await host.getByRole('radio', { name: '2x' }).check({ force: true });
  await host.getByRole('radio', { name: '1x' }).check({ force: true });
  await press(host, 'Correct');
  await expect(rows(host, 'Standings')).toHaveText(['1Ada1 point', '2Ben0 points']);
  await expectCues(host, ['correct']);
  await expect(ada.getByText('Your score: 1')).toBeVisible({ timeout: RECOVERY_TIMEOUT_MS });
});
