import { expect, test, type Browser, type Page } from '@playwright/test';
import { buzz, buzzButton, control, joinPlayers, openContext, press, roomCode } from './game';

const LOCK_OUT = 'Lock out and re-open';
const END_QUESTION = 'Wrong answer ends the question';
const HOST_720 = { width: 1280, height: 720 };
const FORM_MAX_BUTTON_PX = 448;

async function openSettingsForm(browser: Browser): Promise<Page> {
  const context = await openContext(browser, { reducedMotion: 'reduce', viewport: HOST_720 });
  const host = await context.newPage();
  await host.goto('./');
  await host.getByRole('button', { name: 'Host a game' }).click();
  await expect(host.getByRole('radiogroup', { name: 'When an answer is wrong' })).toBeVisible();
  return host;
}

test.describe('re-buzz rule settings', () => {
  test('lock out and re-open keeps the other players in after a wrong answer', async ({
    browser,
  }) => {
    const host = await openSettingsForm(browser);
    await host.getByText(LOCK_OUT, { exact: true }).click();
    await host.getByRole('button', { name: 'Open room' }).click();
    const code = await roomCode(host);
    const [ada, ben] = await joinPlayers(browser, code, ['Ada', 'Ben']);

    await press(host, 'Arm buzzer');
    await expect(buzzButton(ada)).toBeEnabled();
    await buzz(ada);
    await expect(ada.getByText("You're up!")).toBeVisible();
    await press(host, 'Incorrect');

    await expect(control(host, 'End question')).toBeEnabled();
    await expect(buzzButton(ada)).toBeDisabled();
    await expect(buzzButton(ben)).toBeEnabled();
    await buzz(ben);
    await expect(ben.getByText("You're up!")).toBeVisible();
  });

  test('wrong answer ends the question and nobody else may buzz', async ({ browser }) => {
    const host = await openSettingsForm(browser);
    await host.getByText(END_QUESTION, { exact: true }).click();
    await host.getByRole('button', { name: 'Open room' }).click();
    const code = await roomCode(host);
    const [ada, ben] = await joinPlayers(browser, code, ['Ada', 'Ben']);

    await press(host, 'Arm buzzer');
    await expect(buzzButton(ada)).toBeEnabled();
    await buzz(ada);
    await expect(ada.getByText("You're up!")).toBeVisible();
    await press(host, 'Incorrect');

    await expect(control(host, 'Arm buzzer')).toBeEnabled();
    await expect(control(host, 'End question')).toHaveCount(0);
    await expect(buzzButton(ben)).toBeDisabled();
  });

  test('the form keeps its buttons phone-width on a wide display', async ({ browser }) => {
    const host = await openSettingsForm(browser);

    const box = await host.getByRole('button', { name: 'Open room' }).boundingBox();

    expect(box).not.toBeNull();
    expect(box?.width ?? Infinity).toBeLessThanOrEqual(FORM_MAX_BUTTON_PX);
  });
});
