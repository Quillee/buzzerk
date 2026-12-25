import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { textBox } from './helpers';

const SHOTS_DIR = process.env.SHOTS_DIR;
const PHONE = { width: 390, height: 844 };
const LANDSCAPE = { width: 844, height: 390 };
const HOST = { width: 1280, height: 720 };
const VIEWPORTS = [PHONE, LANDSCAPE, HOST];
const BUZZER_VIEWS = ['waiting', 'won', 'rival', 'locked-out', 'late'] as const;
const ROW_COUNT = 12;
const MIN_TARGET_PX = 44;
const LARGE_PX = 24;
const LARGE_BOLD_PX = 18.66;
const AA_TEXT = 4.5;
const AA_LARGE = 3;

async function open(page: Page, view: string): Promise<void> {
  await page.goto(`harness/components.html?view=${view}`);
  await expect(page.locator('main')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

function style(locator: Locator, property: string): Promise<string> {
  return locator.evaluate(
    (element, name) => getComputedStyle(element).getPropertyValue(name),
    property,
  );
}

async function box(locator: Locator) {
  const result = await locator.boundingBox();
  if (result === null) throw new Error('Expected the element to have a bounding box');
  return result;
}

/** WCAG contrast of the element's text over its backgrounds, each gradient stop counted. */
async function contrast(text: Locator, background: Locator = text): Promise<number> {
  return background.evaluate(
    (backdrop, foreground) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (context === null) throw new Error('No canvas context');
      const paint = (layers: readonly string[]) => {
        for (const layer of layers) {
          context.fillStyle = layer;
          context.fillRect(0, 0, 1, 1);
        }
        const channels = [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map((value) => {
          const unit = value / 255;
          return unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
        });
        const [red = 0, green = 0, blue = 0] = channels;
        return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
      };

      const beneath: string[] = [];
      for (let node: Element | null = backdrop; node; node = node.parentElement) {
        beneath.unshift(getComputedStyle(node).backgroundColor);
      }
      const stops = getComputedStyle(backdrop).backgroundImage.match(/rgba?\([^)]*\)/g);
      const color = getComputedStyle(foreground as Element).color;
      const ratios = (stops ?? ['transparent']).map((stop) => {
        const under = paint([...beneath, stop]);
        const over = paint([...beneath, stop, color]);
        return (Math.max(under, over) + 0.05) / (Math.min(under, over) + 0.05);
      });
      return Math.min(...ratios);
    },
    await text.elementHandle(),
  );
}

async function isLargeText(locator: Locator): Promise<boolean> {
  const size = Number.parseFloat(await style(locator, 'font-size'));
  const weight = Number(await style(locator, 'font-weight'));
  return size >= LARGE_PX || (size >= LARGE_BOLD_PX && weight >= 700);
}

function runningAnimations(page: Page): Promise<number> {
  return page.evaluate(() => document.getAnimations().length);
}

async function expectFitsWidth(page: Page): Promise<void> {
  const widths = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(widths.scroll).toBeLessThanOrEqual(widths.client);
}

function won(page: Page) {
  return {
    flash: page.locator('.win-flash'),
    title: page.getByText("You're up!"),
    buzzer: page.getByRole('button', { name: 'Buzz' }),
  };
}

test.describe('motion', () => {
  test('won loops the flash, and shakes and slams once, in separate layers', async ({ page }) => {
    await open(page, 'won');
    const { flash, title, buzzer } = won(page);

    for (const [part, name, iterations] of [
      [flash, 'win-flash', 'infinite'],
      [title, 'won-shake', '1'],
      [buzzer, 'slam', '1'],
    ] as const) {
      expect(await style(part, 'animation-name')).toBe(name);
      expect(await style(part, 'animation-iteration-count')).toBe(iterations);
    }
    expect(await style(flash, 'z-index')).toBe('-1');
    expect(await style(title, 'opacity')).toBe('1');
    expect(Number.parseFloat(await style(flash, 'animation-duration'))).toBeGreaterThanOrEqual(
      0.334,
    );
  });

  test('won comes to rest on the tilt, with the buzzer back in place', async ({ page }) => {
    await open(page, 'won');
    const { flash, title, buzzer } = won(page);
    await expect.poll(() => runningAnimations(page)).toBe(1);
    const animated = [await style(title, 'transform'), await style(buzzer, 'transform')];

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.reload();
    await expect(title).toBeVisible();

    expect(await runningAnimations(page)).toBe(0);
    for (const part of [flash, title, buzzer]) {
      expect(await style(part, 'animation-name')).toBe('none');
    }
    expect([await style(title, 'transform'), await style(buzzer, 'transform')]).toEqual(animated);
    const sine = Number((await style(title, 'transform')).split(',')[1]);
    expect(sine).toBeCloseTo(Math.sin((-2 * Math.PI) / 180), 4);
    expect(await style(buzzer, 'transform')).toBe('none');
    expect(await style(flash, 'opacity')).toBe('1');
    expect(await style(buzzer, 'box-shadow')).not.toBe('none');
  });

  test('the shake and the slam end where they come to rest', async ({ page }) => {
    await open(page, 'won');
    const { title, buzzer } = won(page);

    for (const [part, className] of [
      [title, 'won-title'],
      [buzzer, 'buzzer--slam'],
    ] as const) {
      const lastFrame = await part.evaluate((element, name) => {
        element.classList.remove(name);
        element.getBoundingClientRect();
        element.classList.add(name);
        const [animation] = element.getAnimations();
        if (animation === undefined) throw new Error(`${name} did not animate`);
        animation.pause();
        animation.currentTime = Number(animation.effect?.getComputedTiming().duration) * 0.999;
        const { a, b, c, d, e, f } = new DOMMatrix(getComputedStyle(element).transform);
        animation.finish();
        const resting = new DOMMatrix(getComputedStyle(element).transform);
        return [a - resting.a, b - resting.b, c - resting.c, d - resting.d, e, f - resting.f];
      }, className);
      for (const difference of lastFrame) expect(difference).toBeCloseTo(0, 2);
    }
  });

  for (const view of ['rival', 'locked-out', 'late'] as const) {
    test(`${view} has no animation`, async ({ page }) => {
      await open(page, view);
      await expect(page.getByRole('button', { name: 'Buzz' })).toBeVisible();
      expect(await runningAnimations(page)).toBe(0);
    });
  }
});

test.describe('contrast', () => {
  test('only large text sits on the pink, and it reads', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await open(page, 'won');
    const { flash, title, buzzer } = won(page);

    expect(await isLargeText(title)).toBe(true);
    expect(await contrast(title, flash)).toBeGreaterThanOrEqual(AA_LARGE);
    expect(await isLargeText(buzzer)).toBe(true);
    expect(await contrast(buzzer)).toBeGreaterThanOrEqual(AA_LARGE);
  });

  for (const view of ['rival', 'locked-out', 'late'] as const) {
    test(`the ${view} buzzer label reads on its background`, async ({ page }) => {
      await open(page, view);
      expect(await contrast(page.getByRole('button', { name: 'Buzz' }))).toBeGreaterThanOrEqual(
        AA_TEXT,
      );
    });
  }

  test('locked out wears hazard stripes', async ({ page }) => {
    await open(page, 'locked-out');
    const buzzer = page.getByRole('button', { name: 'Buzz' });
    expect(await style(buzzer, 'background-image')).toContain('repeating-linear-gradient(-45deg');
  });

  test('host controls and standings text read on their backgrounds', async ({ page }) => {
    await open(page, 'host');
    const correct = page.getByRole('button', { name: 'Correct', exact: true }).first();
    expect(await isLargeText(correct)).toBe(true);
    expect(await contrast(correct)).toBeGreaterThanOrEqual(AA_LARGE);

    for (const text of [
      page.getByRole('button', { name: 'Incorrect' }).first(),
      page.getByRole('button', { name: 'End game' }),
      page.getByRole('button', { name: 'Press again to close room' }),
      page.getByText('Locked out', { exact: true }),
      page.getByText('You', { exact: true }),
      page.locator('.standings__rank').first(),
      page.locator('.standings__score').first(),
    ]) {
      expect(await contrast(text)).toBeGreaterThanOrEqual(AA_TEXT);
    }
  });
});

test.describe('host controls', () => {
  test('buttons are large, blunt, set apart, and show focus and disabled', async ({ page }) => {
    await open(page, 'host');
    const buttons = await page.getByRole('button').all();
    expect(buttons).toHaveLength(6);
    for (const button of buttons) {
      const { width, height } = await box(button);
      expect(Math.min(width, height)).toBeGreaterThanOrEqual(MIN_TARGET_PX);
      expect(await style(button, 'border-top-left-radius')).toBe('8px');
    }

    const correct = page.getByRole('button', { name: 'Correct', exact: true });
    const incorrect = page.getByRole('button', { name: 'Incorrect' });
    const left = await box(correct.first());
    const right = await box(incorrect.first());
    expect(right.x - (left.x + left.width)).toBeGreaterThanOrEqual(48);

    for (const button of [correct.nth(1), incorrect.nth(1)]) {
      await expect(button).toBeDisabled();
      expect(await style(button, 'cursor')).toBe('not-allowed');
      expect(await style(button, 'background-color')).toBe('rgb(58, 58, 55)');
    }

    await page.keyboard.press('Tab');
    await expect(correct.first()).toBeFocused();
    expect(await style(correct.first(), 'outline-style')).toBe('solid');
  });

  test('the confirm step keeps the button in place', async ({ page }) => {
    await open(page, 'host');
    const button = page.getByRole('button', { name: 'End game' });
    const before = await box(button);
    await button.evaluate((element) => element.classList.add('button--confirm'));
    expect(await box(button)).toEqual(before);
    expect(await style(button, 'border-top-color')).toBe('rgb(239, 159, 39)');
  });
});

test.describe('standings', () => {
  for (const viewport of VIEWPORTS) {
    test(`rows hold their content at ${viewport.width}x${viewport.height}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await open(page, 'host');
      const rows = page.getByRole('list', { name: 'Standings' }).getByRole('listitem');
      await expect(rows).toHaveCount(ROW_COUNT);

      for (const row of await rows.all()) {
        const overflow = await row.evaluate((item) => item.scrollWidth - item.clientWidth);
        expect(overflow).toBeLessThanOrEqual(0);
      }
      const wide = page.locator('.standings__name').first();
      expect(await style(wide, 'text-overflow')).toBe('ellipsis');
      expect((await box(wide)).height).toBeLessThan(40);
      expect((await box(wide)).width).toBeGreaterThan(80);

      const rightEdges = new Set<number>();
      for (const score of await page.locator('.standings__score').all()) {
        const { x, width } = await box(score);
        rightEdges.add(Math.round(x + width));
      }
      expect(rightEdges.size).toBe(1);
      await expectFitsWidth(page);
    });
  }

  test('a name that does not fit is truncated on a phone', async ({ page }) => {
    await page.setViewportSize(PHONE);
    await open(page, 'host');
    const cut = await page
      .locator('.standings__name')
      .first()
      .evaluate((name) => name.scrollWidth - name.clientWidth);
    expect(cut).toBeGreaterThan(0);
  });
});

test.describe('layouts', () => {
  test('controls sit beside 12 standings rows on a 1280x720 host display', async ({ page }) => {
    await page.setViewportSize(HOST);
    await open(page, 'host');
    const controls = await box(page.locator('.game-layout__controls'));
    const standings = await box(page.locator('.game-layout__standings'));
    expect(standings.x).toBeGreaterThanOrEqual(controls.x + controls.width);

    for (const row of await page.locator('.standings__row').all()) {
      const { y, height } = await box(row);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y + height).toBeLessThanOrEqual(HOST.height);
    }
    const scores = page.locator('.standings__score').first();
    expect(Number.parseFloat(await style(scores, 'font-size'))).toBeGreaterThanOrEqual(32);
  });

  for (const viewport of [PHONE, LANDSCAPE]) {
    test(`controls stack above standings at ${viewport.width}x${viewport.height}`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await open(page, 'host');
      const controls = await box(page.locator('.game-layout__controls'));
      const standings = await box(page.locator('.game-layout__standings'));
      expect(standings.y).toBeGreaterThanOrEqual(controls.y + controls.height);
      await expectFitsWidth(page);
    });
  }

  for (const viewport of VIEWPORTS) {
    test(`the buzzer keeps its place at ${viewport.width}x${viewport.height}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      const boxes = [];
      for (const view of BUZZER_VIEWS) {
        await open(page, view);
        boxes.push(await box(page.getByRole('button', { name: 'Buzz' })));
        await expectFitsWidth(page);
      }
      for (const other of boxes) expect(other).toEqual(boxes[0]);
    });
  }

  test('player standings scroll below the buzzer, or beside it in landscape', async ({ page }) => {
    const list = page.getByRole('list', { name: 'Standings' });
    const buzzer = page.getByRole('button', { name: 'Buzz' });

    await page.setViewportSize(PHONE);
    await open(page, 'waiting');
    const below = await box(buzzer);
    expect((await box(list)).y).toBeGreaterThanOrEqual(below.y + below.height);
    expect(await style(list, 'overflow-y')).toBe('auto');

    await page.setViewportSize(LANDSCAPE);
    const beside = await box(buzzer);
    expect((await box(list)).x).toBeGreaterThanOrEqual(beside.x + beside.width);
  });
});

test.describe('join address', () => {
  for (const { viewport, lines } of [
    { viewport: HOST, lines: 1 },
    { viewport: PHONE, lines: 2 },
  ]) {
    test(`breaks only after a slash at ${viewport.width}x${viewport.height}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await open(page, 'host-game');
      const join = page.locator('.host-game__join');
      await expect(join).toHaveText('Join at https://example.github.io/buzzerk/join');
      const breaks = await join.evaluate(lineStarts);
      expect(breaks.lines).toBeGreaterThanOrEqual(lines);
      expect(breaks.before.filter((char) => char !== '/' && char !== ' ')).toEqual([]);
    });
  }

  test('a long host name wraps inside a 320 px screen', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await open(page, 'host-game-long-address');
    await expect(page.locator('.host-game__join')).toContainText('.example.io/buzzerk/join');
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(width).toBeLessThanOrEqual(320);
  });
});

function lineStarts(element: Element): {
  readonly lines: number;
  readonly before: readonly string[];
} {
  const before: string[] = [];
  let lines = 0;
  let lineTop: number | null = null;
  let previous = '';
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const text = node.textContent ?? '';
    for (let index = 0; index < text.length; index += 1) {
      const range = document.createRange();
      range.setStart(node, index);
      range.setEnd(node, index + 1);
      const rect = range.getClientRects()[0];
      if (rect === undefined) continue;
      if (lineTop === null || Math.abs(rect.top - lineTop) > 1) {
        if (lineTop !== null) before.push(previous);
        lines += 1;
        lineTop = rect.top;
      }
      previous = text.charAt(index);
    }
  }
  return { lines, before };
}

test.describe('notices and captions', () => {
  test('the reconnect notice title is in the primary text colour', async ({ page }) => {
    await open(page, 'reconnect-notice');
    expect(await style(page.locator('.reconnect-notice__title'), 'color')).toBe(
      'rgb(245, 239, 227)',
    );
  });

  test('the message sits centred under the heading on a closed room with standings', async ({
    page,
  }) => {
    await page.setViewportSize(PHONE);
    await open(page, 'room-closed-over');
    const heading = await textBox(page.getByRole('heading', { name: 'Room closed' }));
    const message = await textBox(page.getByText('The host closed the room.', { exact: true }));
    expect(message.x + message.width / 2).toBeCloseTo(heading.x + heading.width / 2, 0);
  });
});

test.describe('gallery shots', () => {
  test.skip(!SHOTS_DIR, 'set SHOTS_DIR to save screenshots');

  test('every view at every size', async ({ page }) => {
    mkdirSync(SHOTS_DIR ?? '', { recursive: true });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    for (const viewport of VIEWPORTS) {
      await page.setViewportSize(viewport);
      for (const view of [...BUZZER_VIEWS, 'host']) {
        await open(page, view);
        await page.screenshot({
          path: join(SHOTS_DIR ?? '', `${view}-${viewport.width}.png`),
          fullPage: true,
        });
      }
    }
  });
});
