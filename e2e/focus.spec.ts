import { expect, test, type Locator, type Page } from '@playwright/test';
import type { RoomState } from '../src/domain/types';
import { BASE, ME, openPlayerRoom, openState, PHONE, PLAYERS, RIVAL, stateNamed } from './states';

const LOCKED_BY_ME: RoomState = { ...BASE, phase: 'locked', winnerId: ME };
const LOCKED_BY_RIVAL: RoomState = { ...BASE, phase: 'locked', winnerId: RIVAL };
const OVER: RoomState = {
  ...BASE,
  phase: 'over',
  standings: PLAYERS.map(({ id, name, score }) => ({ playerId: id, name, score })),
};

async function expectLiveRegion(locator: Locator): Promise<void> {
  const live = await locator.evaluate(
    (element) => element.closest('[aria-live]')?.getAttribute('aria-live') ?? null,
  );
  expect(live, 'enclosing aria-live region').not.toBeNull();
  expect(['polite', 'assertive']).toContain(live);
}

type Box = {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
};
type Stop = {
  readonly name: string;
  readonly box: Box | null;
  readonly column: string | null;
  readonly chip: boolean;
};

const overlapsVertically = (first: Box, second: Box): boolean =>
  second.top < first.bottom && first.top < second.bottom;

// Boxes come from before the first Tab: Tab scrolls the lists, and the order is about layout.
// Each stop is further right in its row, or lower, than the one before. Two columns read in turn,
// controls then standings. A stop after a multiplier chip is compared with the stop before the
// chips, because on portrait phones the chips are drawn below Correct and Incorrect (N16).
function readingOrderProblems(stops: readonly Stop[]): string[] {
  const problems: string[] = [];
  stops.forEach((stop, index) => {
    const previous = stops[index - 1];
    if (previous === undefined) return;
    if (stop.box === null || previous.box === null) {
      problems.push(`${stop.name} has no position`);
      return;
    }
    const anchor = previous.chip
      ? (stops
          .slice(0, index)
          .reverse()
          .find((candidate) => !candidate.chip) ?? previous)
      : previous;
    if (anchor.box === null) return;
    if (anchor.column === 'controls' && stop.column === 'standings') return;
    if (overlapsVertically(anchor.box, stop.box)) {
      if (stop.box.left <= anchor.box.left) {
        problems.push(`${stop.name} is not to the right of ${anchor.name} in its row`);
      }
      return;
    }
    if (stop.box.top < anchor.box.bottom) {
      problems.push(`${stop.name} is above ${anchor.name}`);
    }
  });
  return problems;
}

async function expectTabOrder(page: Page): Promise<void> {
  const stops: readonly Stop[] = await page.evaluate(() => {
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
      const target = element.matches('input[type="radio"]')
        ? (element.closest('label') ?? element)
        : element;
      const box = target.getBoundingClientRect();
      return {
        name: `${element.tagName.toLowerCase()} "${name}"`,
        box: { left: box.left, top: box.top, right: box.right, bottom: box.bottom },
        column: element.closest('.game-layout__controls')
          ? 'controls'
          : element.closest('.game-layout__standings')
            ? 'standings'
            : null,
        chip: element.closest('.multiplier-chips') !== null,
      };
    });
  });
  expect(stops.length, 'tab stops found').toBeGreaterThan(0);

  for (const [index, { name: description }] of stops.entries()) {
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
  expect(readingOrderProblems(stops), 'reading order problems').toEqual([]);
}

test('Tab moves in reading order on the host judging screen at 1280x720', async ({ page }) => {
  await openState(page, stateNamed('host locked, 12 players'));
  await expectTabOrder(page);
});

test('Tab moves in reading order on the host judging screen at 390x844, except the N16 chips', async ({
  page,
}) => {
  await openState(page, { ...stateNamed('host locked, 12 players'), viewport: PHONE });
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

for (const view of ['host-opening', 'host-route-opening']) {
  test(`${view}: "Opening room…" is added to a status region that is already on the page`, async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const texts: string[] = [];
      Object.assign(window, { openingTexts: texts });
      new MutationObserver(() => {
        for (const region of document.querySelectorAll('[role="status"]')) {
          texts.push(region.textContent ?? '');
        }
      }).observe(document, { childList: true, subtree: true, characterData: true });
    });
    await page.goto(`harness/components.html?view=${view}`);
    await expect(page.getByRole('status')).toHaveText('Opening room…');
    const texts = await page.evaluate(
      () => (window as Window & { openingTexts?: string[] }).openingTexts ?? [],
    );
    const emptyAt = texts.indexOf('');
    expect(emptyAt, 'an empty status region is seen before the text').toBeGreaterThanOrEqual(0);
    expect(texts.indexOf('Opening room…'), 'the text is added after the region').toBeGreaterThan(
      emptyAt,
    );
  });
}

test('the saved seats are a list', async ({ page }) => {
  await openState(page, stateNamed('join, saved seat offered'));
  const seats = page.getByRole('list', { name: 'Saved seats' });
  await expect(seats).toBeVisible();
  await expect(seats).toHaveAttribute('role', 'list');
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
