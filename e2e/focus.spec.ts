import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  DEFAULT_ROOM_SETTINGS,
  type Player,
  type PlayerId,
  type RoomBase,
  type RoomCode,
  type RoomState,
} from '../src/domain/types';
import { DESIGN_STATES, openPlayerRoom, openState, PHONE, type DesignState } from './states';

const ME = 'me' as PlayerId;
const RIVAL = 'ada' as PlayerId;
const PLAYERS: readonly Player[] = [
  { id: ME, name: 'Me', score: 2, presence: 'connected' },
  { id: RIVAL, name: 'Ada', score: 3, presence: 'connected' },
  { id: 'ben' as PlayerId, name: 'Ben', score: 1, presence: 'connected' },
];
const BASE: RoomBase = {
  code: 'WXYZ' as RoomCode,
  settings: DEFAULT_ROOM_SETTINGS,
  players: PLAYERS,
  started: true,
  opening: 1,
  barred: [],
  lastJudgment: null,
};
const LOCKED_BY_ME: RoomState = { ...BASE, phase: 'locked', winnerId: ME };
const LOCKED_BY_RIVAL: RoomState = { ...BASE, phase: 'locked', winnerId: RIVAL };
const OVER: RoomState = {
  ...BASE,
  phase: 'over',
  standings: PLAYERS.map(({ id, name, score }) => ({ playerId: id, name, score })),
};

function stateNamed(name: string): DesignState {
  const found = DESIGN_STATES.find((state) => state.name === name);
  if (found === undefined) throw new Error(`No design state named ${name}`);
  return found;
}

async function expectLiveRegion(locator: Locator): Promise<void> {
  const live = await locator.evaluate(
    (element) => element.closest('[aria-live]')?.getAttribute('aria-live') ?? null,
  );
  expect(live, 'enclosing aria-live region').not.toBeNull();
}

async function expectTabOrder(page: Page): Promise<void> {
  const stops = await page.evaluate(() => {
    const focusable = [
      ...document.querySelectorAll<HTMLElement>(
        'button, input, select, textarea, a[href], [tabindex]',
      ),
    ];
    const reachable = focusable.filter((element) => {
      if (element.matches(':disabled') || element.tabIndex < 0) return false;
      if (element.getClientRects().length === 0) return false;
      if (!(element instanceof HTMLInputElement) || element.type !== 'radio') return true;
      const group = [
        ...document.querySelectorAll<HTMLInputElement>(
          `input[type="radio"][name="${element.name}"]`,
        ),
      ];
      return (group.find((radio) => radio.checked) ?? group[0]) === element;
    });
    reachable.forEach((element, index) => element.setAttribute('data-tab-stop', String(index)));
    return reachable.map((element) => {
      const name =
        element.getAttribute('aria-label') ??
        element.textContent?.trim() ??
        element.getAttribute('name') ??
        '';
      return `${element.tagName.toLowerCase()} "${name}"`;
    });
  });
  expect(stops.length, 'tab stops found').toBeGreaterThan(0);

  for (const [index, description] of stops.entries()) {
    await page.keyboard.press('Tab');
    const focused = await page.evaluate(() => {
      const element = document.activeElement;
      const style = element === null ? null : getComputedStyle(element);
      const label = element?.matches('input[type="radio"]') ? element.closest('label') : null;
      const outlined = (node: Element | null) =>
        node !== null &&
        getComputedStyle(node).outlineStyle !== 'none' &&
        Number.parseFloat(getComputedStyle(node).outlineWidth) > 0;
      return {
        stop: element?.getAttribute('data-tab-stop') ?? null,
        focusVisible: element?.matches(':focus-visible') ?? false,
        outlined:
          outlined(element) ||
          outlined(label) ||
          outlined(element?.closest('.option-card') ?? null),
        style: style?.outlineStyle ?? null,
      };
    });
    expect(focused.stop, `tab stop ${index} is ${description}`).toBe(String(index));
    expect(focused.focusVisible, `focus is visible from the keyboard at ${description}`).toBe(true);
    expect(focused.outlined, `focus outline at ${description}`).toBe(true);
  }
}

test('Tab moves in reading order on the host judging screen at 1280x720', async ({ page }) => {
  await openState(page, stateNamed('host locked, 12 players'));
  await expectTabOrder(page);
});

test('Tab moves in reading order on the host settings form at 1280x720', async ({ page }) => {
  await openState(page, stateNamed('host settings'));
  await expectTabOrder(page);
});

test('Tab moves in reading order on the join form', async ({ page }) => {
  await openState(page, stateNamed('join'));
  await expectTabOrder(page);
});

test('the player who wins hears "You\'re up!" in a live region', async ({ page }) => {
  await openPlayerRoom(page, PHONE, LOCKED_BY_ME);
  const headline = page.getByText("You're up!", { exact: true });
  await expect(headline).toBeVisible();
  await expectLiveRegion(headline);
});

test('the player who is beaten hears who buzzed first in a live region', async ({ page }) => {
  await openPlayerRoom(page, PHONE, LOCKED_BY_RIVAL);
  const line = page.getByText('Ada buzzed first', { exact: true });
  await expect(line).toBeVisible();
  await expectLiveRegion(line);
});

test("the host hears the winner's name in a live region", async ({ page }) => {
  await openState(page, stateNamed('host locked, 12 players'));
  const winner = page.locator('h2.host-game__name');
  await expect(winner).toHaveText('Ada');
  await expectLiveRegion(winner);
});

test('the game over heading takes focus and is described by the result', async ({ page }) => {
  await openPlayerRoom(page, PHONE, OVER);
  const heading = page.getByRole('heading', { name: 'Game over' });
  await expect(heading).toBeFocused();
  await expect(heading).toHaveAccessibleDescription('Ada wins');
});
