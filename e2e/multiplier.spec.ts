import { expect, test } from '@playwright/test';
import {
  buzz,
  closeContexts,
  control,
  DOUBLE_CLICK_SETTLED_MS,
  hostRoom,
  joinPlayer,
  joinPlayers,
  press,
} from './game';

const ROSTER_SIZE = 12;
const ROSTER_TIMEOUT_MS = 90_000;
const WIDE = { width: 1280, height: 720 };

test.afterEach(closeContexts);

test('a 3x correct answer and a score edit show on the player screen', async ({ browser }) => {
  const { host, code } = await hostRoom(browser, { viewport: WIDE });
  const ada = await joinPlayer(browser, code, 'Ada');

  await press(host, 'Arm buzzer');
  await buzz(ada);
  await expect(ada.getByText("You're up!")).toBeVisible();
  await host.getByRole('radio', { name: '3x' }).check({ force: true });
  await press(host, 'Correct 3x');
  await expect(ada.getByText('Your score: 3')).toBeVisible();

  await host.getByRole('button', { name: 'Ada, 3 points, edit score' }).click();
  await host.getByRole('textbox', { name: "Ada's score" }).fill('12');
  await host.waitForTimeout(DOUBLE_CLICK_SETTLED_MS);
  await control(host, "Set Ada's score").click();
  await expect(ada.getByText('Your score: 12')).toBeVisible();
  await expect(host.getByRole('button', { name: 'Ada, 12 points, edit score' })).toContainText(
    '12',
  );
});

test('the chips come back at 1x for the next question', async ({ browser }) => {
  const { host, code } = await hostRoom(browser, { viewport: WIDE });
  const ada = await joinPlayer(browser, code, 'Ada');

  await press(host, 'Arm buzzer');
  await buzz(ada);
  await host.getByRole('radio', { name: '2x' }).check({ force: true });
  await press(host, 'Incorrect');
  await press(host, 'Arm buzzer');
  await buzz(ada);

  await expect(host.getByRole('radio', { name: '1x' })).toBeChecked();
  await expect(control(host, 'Correct')).toBeVisible();
});

test('12 players at 1280x720 keep the chips and Correct on screen without scrolling', async ({
  browser,
}) => {
  test.setTimeout(ROSTER_TIMEOUT_MS);
  const { host, code } = await hostRoom(browser, { viewport: WIDE });
  const names = Array.from(
    { length: ROSTER_SIZE },
    (_, index) => `${'W'.repeat(18)}${String(index + 1).padStart(2, '0')}`,
  );
  const players = await joinPlayers(browser, code, names);

  await press(host, 'Arm buzzer');
  const [first] = players;
  if (first === undefined) throw new Error('No player joined');
  await buzz(first);

  for (const chip of ['1x', '2x', '3x']) {
    await expect(host.getByRole('radio', { name: chip })).toBeInViewport({ ratio: 1 });
  }
  await expect(control(host, 'Correct')).toBeInViewport({ ratio: 1 });
  await expect(control(host, 'Incorrect')).toBeInViewport({ ratio: 1 });
  const overflow = await host.evaluate(
    () => document.documentElement.scrollHeight - window.innerHeight,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

test('each multiplier chip is at least 44 px square', async ({ browser }) => {
  const { host, code } = await hostRoom(browser, { viewport: WIDE });
  const ada = await joinPlayer(browser, code, 'Ada');

  await press(host, 'Arm buzzer');
  await buzz(ada);

  for (const chip of ['1x', '2x', '3x']) {
    const box = await host.getByRole('radio', { name: chip }).boundingBox();
    if (box === null) throw new Error(`The ${chip} chip is not on the page`);
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
});

test('ArrowRight moves the chip choice and Correct follows it', async ({ browser }) => {
  const { host, code } = await hostRoom(browser, { viewport: WIDE });
  const ada = await joinPlayer(browser, code, 'Ada');

  await press(host, 'Arm buzzer');
  await buzz(ada);
  await host.getByRole('radio', { name: '1x' }).focus();
  await host.keyboard.press('ArrowRight');

  await expect(host.getByRole('radio', { name: '2x' })).toBeChecked();
  await expect(control(host, 'Correct 2x')).toBeVisible();
});

for (const viewport of [
  { width: 390, height: 844 },
  { width: 320, height: 568 },
]) {
  test(`the chips, Correct, Incorrect and the score editor fit at ${viewport.width}x${viewport.height}`, async ({
    browser,
  }) => {
    const { host, code } = await hostRoom(browser, { viewport });
    const ada = await joinPlayer(browser, code, 'Ada');

    await press(host, 'Arm buzzer');
    await buzz(ada);
    await host.getByRole('button', { name: 'Ada, 0 points, edit score' }).click();

    const fits = [
      ...['1x', '2x', '3x'].map((chip) => host.getByRole('radio', { name: chip })),
      control(host, 'Correct'),
      control(host, 'Incorrect'),
      host.getByRole('textbox', { name: "Ada's score" }),
      host.getByRole('button', { name: "Cancel editing Ada's score" }),
    ];
    for (const target of fits) {
      const box = await target.boundingBox();
      if (box === null) throw new Error('A control is not on the page');
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
    }
    const overflow = await host.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
}
