import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import type { HostMessage } from '../src/domain/protocol';
import {
  DEFAULT_ROOM_SETTINGS,
  type Barred,
  type Judgment,
  type Player,
  type PlayerId,
  type RoomBase,
  type RoomCode,
  type RoomState,
} from '../src/domain/types';
import { control, DOUBLE_CLICK_SETTLED_MS } from './game';
import {
  DESIGN_STATES,
  expectBebasLoaded,
  HOST,
  openState,
  PHONE,
  type DesignState,
  type Viewport,
} from './states';

type AxeResults = Awaited<ReturnType<AxeBuilder['analyze']>>;
type Screen = {
  readonly name: string;
  readonly size: 'phone' | 'host';
  readonly open: (page: Page, viewport: Viewport) => Promise<void>;
};
type LayoutReport = {
  readonly controls: number;
  readonly small: readonly string[];
  readonly overflow: number;
};
type BuzzerCase = {
  readonly name: string;
  readonly room: RoomState;
  readonly text: string;
  readonly pressFirst?: boolean;
};

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
const LIVE_STATUS_TEXTS: readonly string[] = ['Joining…', 'Opening room…'];
const TOUCH_MIN_PX = 44;
test.use({ reducedMotion: 'reduce' });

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
const armed = (extra: Partial<RoomBase> = {}): RoomState => ({
  ...BASE,
  ...extra,
  phase: 'armed',
  armedAt: 0,
  candidates: [],
});
const locked = (winnerId: PlayerId, extra: Partial<RoomBase> = {}): RoomState => ({
  ...BASE,
  ...extra,
  phase: 'locked',
  winnerId,
});
const idle = (extra: Partial<RoomBase> = {}): RoomState => ({
  ...BASE,
  ...extra,
  phase: 'idle',
  interrupted: false,
});
const over: RoomState = {
  ...BASE,
  phase: 'over',
  standings: PLAYERS.map(({ id, name, score }) => ({ playerId: id, name, score })),
};
const bar = (playerId: PlayerId, reason: Barred['reason']): Barred => ({ playerId, reason });
const wrong = (playerId: PlayerId): Judgment => ({ playerId, verdict: 'incorrect', points: 0 });

const BUZZER_CASES: readonly BuzzerCase[] = [
  { name: 'armed', room: armed(), text: 'Buzzer is open' },
  {
    name: 'pressed',
    room: armed(),
    text: 'Buzzed! Checking who was first',
    pressFirst: true,
  },
  { name: 'won', room: locked(ME), text: "You're up!" },
  { name: 'beaten', room: locked(RIVAL), text: 'Ada buzzed first' },
  {
    name: 'locked out',
    room: armed({ barred: [bar(ME, 'incorrect')], lastJudgment: wrong(ME) }),
    text: 'Your answer was wrong',
  },
  {
    name: 'late',
    room: locked(RIVAL, { barred: [bar(ME, 'joinedLate')] }),
    text: "You're in from the next question",
  },
  {
    name: 'between questions',
    room: idle({ lastJudgment: { playerId: RIVAL, verdict: 'correct', points: 1 } }),
    text: 'Ada answered correctly: +1 point',
  },
  { name: 'game over', room: over, text: 'Game over' },
];
const send = (page: Page, message: HostMessage) =>
  page.evaluate((sent) => window.fakeHost?.send(sent), message);

async function openBuzzer(page: Page, viewport: Viewport, buzzerCase: BuzzerCase): Promise<void> {
  await page.setViewportSize(viewport);
  await page.goto('harness/player.html');
  await page.waitForFunction(() => window.fakeHost?.received.length === 1);
  await send(page, { type: 'joinAccepted', playerId: ME });
  await send(page, { type: 'snapshot', state: buzzerCase.room });
  await expectBebasLoaded(page);
  if (buzzerCase.pressFirst === true) {
    await page.getByRole('button', { name: 'Buzz' }).click();
  }
  await expect(page.getByText(buzzerCase.text, { exact: true }).first()).toBeVisible();
}

function stateNamed(name: string): DesignState {
  const found = [...DESIGN_STATES, ...EXTRA_STATES].find((state) => state.name === name);
  if (found === undefined) throw new Error(`No design state named ${name}`);
  return found;
}

function sizeOf(viewport: Viewport): 'phone' | 'host' {
  return viewport === PHONE ? 'phone' : 'host';
}

function designScreen(state: DesignState): Screen {
  return {
    name: state.name,
    size: sizeOf(state.viewport),
    open: (page, viewport) => openState(page, { ...state, viewport }),
  };
}

async function openRoute(
  page: Page,
  viewport: Viewport,
  path: string,
  ready: Locator,
): Promise<void> {
  await page.setViewportSize(viewport);
  await page.goto(path);
  await expect(ready).toBeVisible();
  await expectBebasLoaded(page);
}

const EXTRA_STATES: readonly DesignState[] = [
  {
    name: 'joining',
    role: 'player',
    rules: [],
    text: 'Joining…',
    viewport: PHONE,
    view: 'joining',
  },
  {
    name: 'host opening room',
    role: 'host private',
    rules: [],
    text: 'Opening room…',
    viewport: HOST,
    view: 'host-opening',
  },
];

async function openScoreEdit(page: Page): Promise<Locator> {
  await openState(page, stateNamed('host armed, 12 players'));
  await page.getByRole('button', { name: 'Ada, 0 points, edit score' }).click();
  const field = page.getByRole('textbox', { name: "Ada's score" });
  await expect(field).toBeVisible();
  return field;
}

const SCREENS: readonly Screen[] = [
  ...[...DESIGN_STATES, ...EXTRA_STATES].map(designScreen),
  {
    name: 'host score edit open',
    size: 'host',
    open: async (page) => {
      await openScoreEdit(page);
    },
  },
  {
    name: 'host score edit refused',
    size: 'host',
    open: async (page) => {
      const field = await openScoreEdit(page);
      await field.fill('10000');
      await page.waitForTimeout(DOUBLE_CLICK_SETTLED_MS);
      await control(page, "Set Ada's score").click();
      await expect(
        page.getByRole('alert').filter({ hasText: 'Enter a whole number from 0 to 9999.' }),
      ).toBeVisible();
      await expect(field).toHaveAttribute('aria-invalid', 'true');
    },
  },
  ...BUZZER_CASES.map((buzzerCase): Screen => ({
    name: `buzzer ${buzzerCase.name}`,
    size: 'phone',
    open: (page, viewport) => openBuzzer(page, viewport, buzzerCase),
  })),
  {
    name: 'route /',
    size: 'phone',
    open: (page, viewport) =>
      openRoute(page, viewport, './', page.getByRole('button', { name: 'Join a game' })),
  },
  {
    name: 'route /host (settings)',
    size: 'host',
    open: (page, viewport) =>
      openRoute(
        page,
        viewport,
        './host',
        page.getByText('When an answer is wrong', { exact: true }),
      ),
  },
  {
    name: 'route /join',
    size: 'phone',
    open: (page, viewport) => openRoute(page, viewport, './join', page.getByLabel('Your name')),
  },
];

function phoneViewport(testInfo: TestInfo): Viewport {
  const { isMobile, viewport } = testInfo.project.use;
  return isMobile === true && viewport !== undefined && viewport !== null ? viewport : PHONE;
}

function viewportFor(screen: Screen, testInfo: TestInfo): Viewport {
  return screen.size === 'phone' ? phoneViewport(testInfo) : HOST;
}

async function analyze(page: Page, name: string): Promise<AxeResults> {
  const results = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  if (results.incomplete.length > 0) {
    const rules = results.incomplete.map((result) => result.id).join(', ');
    console.log(`axe incomplete [${name}]: ${rules}`);
  }
  return results;
}

function describeViolations(
  results: AxeResults,
  include: (rule: string) => boolean = () => true,
): string[] {
  return results.violations
    .filter((violation) => include(violation.id))
    .flatMap((violation) =>
      violation.nodes.map(
        (node) => `${violation.id} at ${node.target.join(' ')}: ${violation.help}`,
      ),
    );
}

function measureLayout(minimum: number): LayoutReport {
  const shown = (element: Element): boolean => {
    const box = element.getBoundingClientRect();
    return (
      box.width > 0 &&
      box.height > 0 &&
      getComputedStyle(element).visibility !== 'hidden' &&
      element.closest('.visually-hidden') === null
    );
  };
  const describe = (element: Element): string =>
    `${element.tagName.toLowerCase()}.${element.getAttribute('class') ?? ''} "${(element.textContent ?? '').trim()}"`;
  const targets = [...document.querySelectorAll('button, input')].flatMap((element) => {
    if (!(element instanceof HTMLInputElement)) return [element];
    if (element.type === 'hidden') return [];
    if (element.type === 'radio') return [element.labels?.[0] ?? element];
    return [element];
  });
  const visibleTargets = targets.filter(shown);
  const small = visibleTargets.flatMap((element) => {
    const box = element.getBoundingClientRect();
    if (box.width >= minimum && box.height >= minimum) return [];
    return [`${describe(element)} is ${box.width.toFixed(0)} by ${box.height.toFixed(0)} px`];
  });
  const root = document.documentElement;
  return {
    controls: visibleTargets.length,
    small,
    overflow: root.scrollWidth - root.clientWidth,
  };
}

function measureFields(): string[] {
  const shown = (element: Element): boolean => {
    const box = element.getBoundingClientRect();
    return (
      box.width > 0 &&
      box.height > 0 &&
      getComputedStyle(element).visibility !== 'hidden' &&
      element.closest('.visually-hidden') === null
    );
  };
  const parseColor = (value: string): number[] => {
    const parts = (value.match(/[\d.]+/g) ?? []).map(Number);
    const scale = value.startsWith('color(') ? 255 : 1;
    return [
      (parts[0] ?? 0) * scale,
      (parts[1] ?? 0) * scale,
      (parts[2] ?? 0) * scale,
      parts[3] ?? 1,
    ];
  };
  const luminance = (rgb: readonly number[]): number => {
    const [r = 0, g = 0, b = 0] = rgb.map((channel) => {
      const value = channel / 255;
      return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const surfaceBehind = (element: Element): number[] => {
    for (let node = element.parentElement; node !== null; node = node.parentElement) {
      const color = parseColor(getComputedStyle(node).backgroundColor);
      if (color[3] === 1) return color;
    }
    return [255, 255, 255, 1];
  };
  return [...document.querySelectorAll('input')]
    .filter((element) => shown(element) && !['radio', 'checkbox', 'hidden'].includes(element.type))
    .flatMap((element) => {
      const border = parseColor(getComputedStyle(element).borderTopColor);
      const surface = surfaceBehind(element);
      const alpha = border[3] ?? 1;
      const blended = border
        .slice(0, 3)
        .map((channel, index) => channel * alpha + (surface[index] ?? 0) * (1 - alpha));
      const [light = 0, dark = 0] = [luminance(blended), luminance(surface)].sort((a, b) => b - a);
      const ratio = (light + 0.05) / (dark + 0.05);
      if (ratio >= 3) return [];
      const label = `${element.tagName.toLowerCase()}.${element.getAttribute('class') ?? ''}`;
      return [`${label} border is ${ratio.toFixed(2)}:1 against its surface`];
    });
}

function measureScoreNames(): string[] {
  return [...document.querySelectorAll('.standings__score--edit')].flatMap((element) => {
    const name = element.getAttribute('aria-label') ?? element.textContent ?? '';
    const score = (element.firstChild?.textContent ?? '').trim();
    if (name.includes(score)) return [];
    return [`"${name}" does not contain the score ${score}`];
  });
}

function measureLiveStatus(texts: readonly string[]): string[] {
  const inLiveRegion = (element: Element): boolean =>
    element.closest('[aria-live], [role="status"], [role="alert"]') !== null;
  return texts.flatMap((text) => {
    const found = [...document.querySelectorAll('body *')].find(
      (element) => element.children.length === 0 && (element.textContent ?? '').trim() === text,
    );
    if (found === undefined) return [];
    if (inLiveRegion(found)) return [];
    return [`"${text}" is not inside a live region`];
  });
}

async function fieldMessages(page: Page): Promise<string[]> {
  return page.evaluate(measureFields);
}

async function liveMessages(page: Page): Promise<string[]> {
  return page.evaluate(measureLiveStatus, LIVE_STATUS_TEXTS);
}

async function muteMessages(page: Page): Promise<string[]> {
  const chip = page.getByRole('button', { name: /^Sound (on|off)$/ });
  if ((await chip.count()) === 0) return [];
  const read = () =>
    chip.evaluate((element) => ({
      label: (element.textContent ?? '').trim(),
      pressed: element.getAttribute('aria-pressed'),
    }));
  const before = await read();
  await chip.click();
  const after = await read();
  if (before.label !== after.label && before.pressed === null && after.pressed === null) return [];
  return [
    `label ${JSON.stringify(before.label)} -> ${JSON.stringify(after.label)} and aria-pressed ${String(before.pressed)} -> ${String(after.pressed)}`,
  ];
}

async function layoutMessages(page: Page, size: 'phone' | 'host'): Promise<string[]> {
  if (size !== 'phone') return [];
  const layout = await page.evaluate(measureLayout, TOUCH_MIN_PX);
  return [
    ...(layout.controls > 0 ? [] : ['no visible controls were measured']),
    ...layout.small.map((item) => `touch target under ${TOUCH_MIN_PX} px: ${item}`),
    ...(layout.overflow > 0 ? [`page is ${layout.overflow} px wider than the screen`] : []),
  ];
}

for (const screen of SCREENS) {
  test(`${screen.name}: axe, touch size, sideways scroll and the finding checks`, async ({
    page,
  }, testInfo) => {
    await screen.open(page, viewportFor(screen, testInfo));
    const results = await analyze(page, screen.name);
    expect.soft(results.passes.length, `axe passes on ${screen.name}`).toBeGreaterThan(0);
    expect.soft(describeViolations(results), `axe violations on ${screen.name}`).toEqual([]);
    expect
      .soft(await layoutMessages(page, screen.size), 'touch size and sideways scroll')
      .toEqual([]);
    expect.soft(await fieldMessages(page), 'N5 input borders').toEqual([]);
    expect.soft(await liveMessages(page), 'N6 live region').toEqual([]);
    expect.soft(await page.evaluate(measureScoreNames), 'N10 score button name').toEqual([]);
    expect.soft(await muteMessages(page), 'N13 mute chip').toEqual([]);
  });
}
