import { expect, test, type Page } from '@playwright/test';
import {
  buzzButton,
  closeContexts,
  control,
  hostRoom,
  joinPlayer,
  openContext,
  press,
  roomCode,
  settle,
  status,
} from './game';

const FULL_GAME_TIMEOUT_MS = 90_000;
const MAX_TABS = 8;
const WIDE = { width: 1280, height: 720 };

test.afterEach(closeContexts);

const rows = (page: Page, list: string) =>
  page.getByRole('list', { name: list, exact: true }).getByRole('listitem');

async function expectText(pages: readonly Page[], text: string): Promise<void> {
  await Promise.all(
    pages.map((page) => expect(page.getByText(text, { exact: true })).toBeVisible()),
  );
}

async function expectBuzzable(open: readonly Page[], shut: readonly Page[]): Promise<void> {
  await Promise.all([
    ...open.map((page) => expect(buzzButton(page)).toBeEnabled()),
    ...shut.map((page) => expect(buzzButton(page)).toBeDisabled()),
  ]);
}

async function expectWinner(host: Page, name: string): Promise<void> {
  await expect(status(host).getByRole('heading', { name, exact: true })).toBeVisible();
}

async function tabTo(page: Page, name: string): Promise<void> {
  const target = control(page, name);
  await expect(target).toBeEnabled();
  for (let tabs = 0; tabs < MAX_TABS; tabs += 1) {
    await page.keyboard.press('Tab');
    if (await target.evaluate((element) => element === document.activeElement)) return;
  }
  throw new Error(`Tab does not reach ${name}`);
}

test('one host and three players play from lobby to game over, again, and close', async ({
  browser,
}) => {
  test.setTimeout(FULL_GAME_TIMEOUT_MS);
  const { host, code } = await hostRoom(browser, { viewport: WIDE });
  const ada = await joinPlayer(browser, code, 'Ada');
  const ben = await joinPlayer(browser, code, 'Ben');
  const cat = await joinPlayer(browser, code, 'Cat');

  await test.step('lobby', async () => {
    await expect(host.getByText('3 of 12 players')).toBeVisible();
    await expect(rows(host, 'Players')).toHaveText(['Ada', 'Ben', 'Cat']);
    await expect(rows(ben, 'Players')).toHaveText(['Ada', 'Ben (you)', 'Cat']);
    await expectText([ada, ben, cat], 'Waiting for the host');
    await expectBuzzable([], [ada, ben, cat]);
  });

  await test.step('a correct answer scores', async () => {
    await press(host, 'Arm buzzer');
    await expectText([ada, ben, cat], 'Buzzer is open');
    await buzzButton(ada).click();
    await expectText([ada], "You're up!");
    await expectText([ben, cat], 'Ada buzzed first');
    await expectWinner(host, 'Ada');
    await expectBuzzable([], [ada, ben, cat]);

    await press(host, 'Correct');
    await expect(status(host)).toContainText('Ada answered correctly');
    await expect(rows(host, 'Standings')).toHaveText([
      '1Ada1 point',
      '2Ben0 points',
      '2Cat0 points',
    ]);
    await expectText([ada, ben, cat], 'Ada answered correctly: +1 point');
    await expect(rows(ada, 'Standings')).toHaveText([
      '1AdaYou1 point',
      '2Ben0 points',
      '2Cat0 points',
    ]);
  });

  const dan =
    await test.step('a wrong answer re-opens for the others, and a late joiner sits out', async () => {
      await press(host, 'Arm buzzer');
      await expectText([ada], 'Your score: 1');
      await expectText([ben, cat], 'Your score: 0');
      await buzzButton(ben).click();
      await expectText([ben], "You're up!");
      await expectText([ada, cat], 'Ben buzzed first');

      const late = await joinPlayer(browser, code, 'Dan');
      await expectText([late], "You're in from the next question");
      await expectText([late], 'Ben buzzed first');
      await expect(host.getByText('4 of 12 players')).toBeVisible();

      await press(host, 'Incorrect');
      await expectText([ben], 'Locked out for this question');
      await expectText([ben], 'Your answer was wrong');
      await expectText([ada, cat], 'Ben answered incorrectly');
      await expectText([ada, cat], 'Buzzer is open');
      await expectBuzzable([ada, cat], [ben, late]);
      await expect(rows(host, 'Standings')).toHaveText([
        '1Ada1 point',
        '2BenLocked out0 points',
        '2Cat0 points',
        '2DanSitting out0 points',
      ]);

      await buzzButton(cat).click();
      await expectText([cat], "You're up!");
      await expectText([ada, ben, late], 'Cat buzzed first');
      await expectWinner(host, 'Cat');
      await press(host, 'Correct');
      await expectText([ada, ben, cat, late], 'Cat answered correctly: +1 point');
      return late;
    });
  const everyone = [ada, ben, cat, dan];

  await test.step('nobody gets a question', async () => {
    await press(host, 'Arm buzzer');
    await expectBuzzable(everyone, []);
    for (const [index, player] of everyone.entries()) {
      await buzzButton(player).click();
      await expectText([player], "You're up!");
      await press(host, 'Incorrect');
      if (index < everyone.length - 1) {
        await expectBuzzable(everyone.slice(index + 1), everyone.slice(0, index + 1));
      }
    }
    await expect(status(host)).toContainText('Dan answered incorrectly');
    await expect(status(host)).toContainText('Nobody else can buzz');
    await expectText(everyone, 'Nobody got it');
    await expect(rows(dan, 'Standings')).toHaveText([
      '1Ada1 point',
      '1Cat1 point',
      '3Ben0 points',
      '3DanYou0 points',
    ]);
  });

  await test.step('a question can end without a buzz', async () => {
    await press(host, 'Arm buzzer');
    await expectBuzzable(everyone, []);
    await press(host, 'End question');
    await expect(status(host)).toContainText('Question ended');
    await expectText(everyone, 'Waiting for the host');
  });

  await test.step('a wrong judgment is undone and put right', async () => {
    await press(host, 'Arm buzzer');
    await buzzButton(dan).click();
    await expectWinner(host, 'Dan');
    await press(host, 'Incorrect');
    await expectText([dan], 'Locked out for this question');
    await expectText([ada, ben, cat], 'Dan answered incorrectly');
    await expectText([ada, ben, cat], 'Buzzer is open');

    await press(host, 'Undo');
    await expectWinner(host, 'Dan');
    await expectText([dan], "You're up!");
    await expectText([ada, ben, cat], 'Dan buzzed first');
    await press(host, 'Correct');
    await expectText(everyone, 'Dan answered correctly: +1 point');
  });

  await test.step('three players tie and everyone sees the final standings', async () => {
    await press(host, 'End game');
    await expectText(everyone, 'Dan answered correctly: +1 point');
    await press(host, 'Press again to end game');

    await expect(status(host)).toContainText('Game over');
    await expect(status(host)).toContainText('Ada, Cat and Dan win');
    await expectText([ada, cat, dan], 'You share the win');
    await expectText([ben], 'Ada, Cat and Dan win');
    const final = [
      ['Ada', '1', '1 point'],
      ['Cat', '1', '1 point'],
      ['Dan', '1', '1 point'],
      ['Ben', '4', '0 points'],
    ] as const;
    const finalFor = (own: string | null) =>
      final.map(([name, rank, score]) => `${rank}${name}${name === own ? 'You' : ''}${score}`);
    await expect(rows(host, 'Final standings')).toHaveText(finalFor(null));
    await expect(rows(ada, 'Final standings')).toHaveText(finalFor('Ada'));
    await expect(rows(ben, 'Final standings')).toHaveText(finalFor('Ben'));
    await expect(rows(cat, 'Final standings')).toHaveText(finalFor('Cat'));
    await expect(rows(dan, 'Final standings')).toHaveText(finalFor('Dan'));
  });

  await test.step('a second game starts from 0', async () => {
    await press(host, 'Play again');
    await expect(rows(host, 'Players')).toHaveText(['Ada', 'Ben', 'Cat', 'Dan']);
    await expectText(everyone, 'Waiting for the host');
    await press(host, 'Arm buzzer');
    await expectText(everyone, 'Your score: 0');
    await expect(rows(host, 'Standings')).toHaveText([
      '1Ada0 points',
      '1Ben0 points',
      '1Cat0 points',
      '1Dan0 points',
    ]);
    await buzzButton(ben).click();
    await expectWinner(host, 'Ben');
    await press(host, 'Correct');
    await expectText(everyone, 'Ben answered correctly: +1 point');
    await press(host, 'End game');
    await press(host, 'Press again to end game');
    await expect(status(host)).toContainText('Ben wins');
    await expectText([ben], 'You win!');
    await expectText([ada, cat, dan], 'Ben wins');
  });

  await test.step('closing the room keeps the final standings', async () => {
    await press(host, 'Close room');
    await expect(host.getByRole('heading', { name: 'Room closed' })).toBeVisible();
    await expect(host.getByText('Ben wins', { exact: true })).toBeVisible();
    await expect(rows(host, 'Final standings')).toHaveText([
      '1Ben1 point',
      '2Ada0 points',
      '2Cat0 points',
      '2Dan0 points',
    ]);
    for (const player of everyone) {
      await expect(player.getByRole('heading', { name: 'Room closed' })).toBeVisible();
      await expect(rows(player, 'Final standings')).toHaveText([
        /^1Ben(You)?1 point$/,
        /^2Ada(You)?0 points$/,
        /^2Cat(You)?0 points$/,
        /^2Dan(You)?0 points$/,
      ]);
    }
  });
});

test('a host and a player play a game with the keyboard only', async ({ browser }) => {
  const host = await (await openContext(browser, { viewport: WIDE })).newPage();
  const pressKey = async (name: string, key: string) => {
    await tabTo(host, name);
    await settle(host, name);
    await host.keyboard.press(key);
  };
  await host.goto('./');
  await tabTo(host, 'Host a game');
  await host.keyboard.press('Enter');
  await tabTo(host, 'Open room');
  await host.keyboard.press('Enter');
  const code = await roomCode(host);

  const ada = await (await openContext(browser, { viewport: WIDE })).newPage();
  await ada.goto('./');
  await tabTo(ada, 'Join a game');
  await ada.keyboard.press('Enter');
  await expect(ada.getByRole('heading', { name: 'Join a game' })).toBeFocused();
  await ada.keyboard.press('Tab');
  await ada.keyboard.type(code);
  await ada.keyboard.press('Tab');
  await ada.keyboard.type('Ada');
  await ada.keyboard.press('Enter');
  await expectText([ada], 'Waiting for the host');

  await pressKey('Arm buzzer', 'Enter');
  await expect(buzzButton(ada)).toBeEnabled();
  await expect(buzzButton(ada)).toBeFocused();
  await ada.keyboard.press('Space');
  await expectText([ada], "You're up!");
  await expectWinner(host, 'Ada');
  await pressKey('Correct', 'Space');
  await expectText([ada], 'Ada answered correctly: +1 point');

  await pressKey('End game', 'Enter');
  await expect(control(host, 'Press again to end game')).toBeFocused();
  await settle(host, 'Press again to end game');
  await host.keyboard.press('Enter');
  await expect(status(host)).toContainText('Ada wins');
  await expectText([ada], 'You win!');
  await expect(ada.getByRole('heading', { name: 'Game over' })).toBeFocused();

  await pressKey('Close room', 'Space');
  await expect(host.getByRole('heading', { name: 'Room closed' })).toBeFocused();
  await expect(ada.getByRole('heading', { name: 'Room closed' })).toBeFocused();
});

test('the animated screens do not block a judged round', async ({ browser }) => {
  const moving = { reducedMotion: 'no-preference' } as const;
  const { host, code } = await hostRoom(browser, { viewport: WIDE, ...moving });
  const ada = await joinPlayer(browser, code, 'Ada', moving);
  const ben = await joinPlayer(browser, code, 'Ben', moving);
  const expectMoving = async (page: Page, animation: string) => {
    await expect
      .poll(() =>
        page.evaluate(() =>
          document.getAnimations().map((running) => (running as CSSAnimation).animationName),
        ),
      )
      .toContain(animation);
  };
  // Playwright waits for a button to stand still before a click; people press it while it moves.
  const pressMoving = async (player: Page) => {
    await expect(buzzButton(player)).toBeEnabled();
    await expectMoving(player, 'breathe');
    const box = await buzzButton(player).boundingBox();
    if (box === null) throw new Error('The buzzer has no box');
    await player.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  };

  await press(host, 'Arm buzzer');
  await expectMoving(host, 'breathe');
  await pressMoving(ada);
  await expectText([ada], "You're up!");
  await expectMoving(ada, 'win-flash');
  await expectText([ben], 'Ada buzzed first');

  await press(host, 'Incorrect');
  await expectText([ada], 'Locked out for this question');
  await pressMoving(ben);
  await expectText([ben], "You're up!");
  await expectText([ada], 'Ben buzzed first');

  await press(host, 'Correct');
  await expect(rows(host, 'Standings')).toHaveText(['1Ben1 point', '2Ada0 points']);
  await expectText([ada, ben], 'Ben answered correctly: +1 point');
});
