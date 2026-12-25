import { expect, test, type BrowserContextOptions, type TestInfo } from '@playwright/test';
import { buzzButton, closeContexts, control, hostRoom, joinPlayer, press } from './game';

const FULL_GAME_TIMEOUT_MS = 90_000;
const WIDE = { width: 1280, height: 720 };

test.afterEach(closeContexts);

function phoneOptions(testInfo: TestInfo): BrowserContextOptions {
  const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = testInfo.project.use;
  return {
    ...(viewport ? { viewport } : {}),
    ...(userAgent ? { userAgent } : {}),
    ...(deviceScaleFactor ? { deviceScaleFactor } : {}),
    ...(isMobile === undefined ? {} : { isMobile }),
    ...(hasTouch === undefined ? {} : { hasTouch }),
  };
}

test('two phone players join, one buzzes first, and the host judges it correct', async ({
  browser,
}, testInfo) => {
  test.setTimeout(FULL_GAME_TIMEOUT_MS);
  const phone = phoneOptions(testInfo);
  const touch = testInfo.project.use.hasTouch === true;
  const { host, code } = await hostRoom(browser, { viewport: WIDE });
  const ada = await joinPlayer(browser, code, 'Ada', phone);
  const ben = await joinPlayer(browser, code, 'Ben', phone);
  await expect(host.getByText('2 of 12 players')).toBeVisible();

  await press(host, 'Arm buzzer');
  await expect(buzzButton(ada)).toBeEnabled();
  await expect(buzzButton(ben)).toBeEnabled();
  if (touch) await buzzButton(ada).tap();
  else await buzzButton(ada).click();
  await expect(ada.getByText("You're up!")).toBeVisible();
  await expect(ben.getByText('Ada buzzed first')).toBeVisible();

  await press(host, 'Correct');
  await expect(ada.getByText('Your score: 1')).toBeVisible();
  await expect(control(host, 'Arm buzzer')).toBeVisible();
});
