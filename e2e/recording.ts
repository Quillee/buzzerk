import {
  expect,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test';
import { PHONE } from './helpers';
import { buzzButton, openContext, press, roomCode, SETTLED_MS, status } from './game';

export const WIDE = { width: 1280, height: 720 };
export const LOCK_OUT = 'Lock out and re-open';
export const END_QUESTION = 'Wrong answer ends the question';

// Runs before any page script. It replaces the audio context with one that keeps every scheduled
// oscillator (frequency, wave and start time) and counts how many contexts were created.
const RECORDER_SCRIPT = `
(() => {
  const record = { contexts: 0, tones: [] };
  Object.defineProperty(window, '__buzzerkAudio', { value: record });
  const origin = performance.now();
  const param = () => {
    const parameter = {
      value: 0,
      setValueAtTime(value) { parameter.value = value; return parameter; },
      linearRampToValueAtTime() { return parameter; },
      exponentialRampToValueAtTime() { return parameter; },
    };
    return parameter;
  };
  class RecordingAudioContext {
    constructor() {
      record.contexts += 1;
      this.state = 'running';
      this.destination = {};
    }
    get currentTime() { return (performance.now() - origin) / 1000; }
    resume() { this.state = 'running'; return Promise.resolve(); }
    createOscillator() {
      const frequency = param();
      const oscillator = {
        type: 'sine',
        frequency,
        connect() {},
        start(at) { record.tones.push({ frequency: frequency.value, wave: oscillator.type, at }); },
        stop() {},
      };
      return oscillator;
    }
    createGain() { return { gain: param(), connect() {} }; }
  }
  window.AudioContext = RecordingAudioContext;
  window.webkitAudioContext = RecordingAudioContext;
})();
`;

// The tone frequencies of each cue, in the order the engine schedules them (src/sound/webAudio.ts).
const CUE_FREQUENCIES = {
  buzzerOpen: [440, 660],
  buzzWon: [196, 392],
  correct: [523, 659, 784],
  wrong: [220, 147],
  gameOver: [392, 330, 262, 196],
} as const;
export type Cue = keyof typeof CUE_FREQUENCIES;
const CUES = Object.keys(CUE_FREQUENCIES) as Cue[];

// `at` is the context time the tone was scheduled for. Cues are told apart by their frequencies, and
// their order is the order the engine scheduled them in.
type Tone = { readonly frequency: number; readonly wave: string; readonly at: number };
type Recording = { readonly contexts: number; readonly tones: readonly Tone[] };

async function readRecording(page: Page): Promise<Recording> {
  return page.evaluate(() => {
    const record = (globalThis as unknown as { __buzzerkAudio?: Recording }).__buzzerkAudio;
    if (record === undefined) return { contexts: 0, tones: [] };
    return { contexts: record.contexts, tones: [...record.tones] };
  });
}

// Groups the scheduled tones back into cues. A tone that no cue explains is a failure.
function cuesIn(tones: readonly Tone[]): Cue[] {
  const cues: Cue[] = [];
  let index = 0;
  while (index < tones.length) {
    const cue = CUES.find((name) =>
      CUE_FREQUENCIES[name].every(
        (frequency, offset) => tones[index + offset]?.frequency === frequency,
      ),
    );
    if (cue === undefined) {
      const heard = tones.slice(index).map((tone) => tone.frequency);
      throw new Error(`No cue plays the tones ${heard.join(', ')}`);
    }
    cues.push(cue);
    index += CUE_FREQUENCIES[cue].length;
  }
  return cues;
}

export async function expectCues(page: Page, expected: readonly Cue[]): Promise<void> {
  await expect.poll(async () => cuesIn((await readRecording(page)).tones)).toEqual(expected);
}

export async function expectContexts(page: Page, contexts: number): Promise<void> {
  expect((await readRecording(page)).contexts).toBe(contexts);
}

// Gives queued cues time to arrive, so a test can say that none played.
export async function settleSounds(page: Page): Promise<void> {
  await page.waitForTimeout(SETTLED_MS);
}

// Sound unlocks on any click that reaches the document. A click on the body touches no control.
export async function unlockSound(page: Page): Promise<void> {
  await page.evaluate(() => {
    document.body.click();
  });
}

export async function recordedContext(
  browser: Browser,
  options: Parameters<Browser['newContext']>[0] = {},
): Promise<BrowserContext> {
  const context = await openContext(browser, { reducedMotion: 'reduce', ...options });
  await context.addInitScript(RECORDER_SCRIPT);
  return context;
}

export async function recordedHost(
  browser: Browser,
  rule: string,
): Promise<{ readonly host: Page; readonly code: string }> {
  const context = await recordedContext(browser, { viewport: WIDE });
  const host = await context.newPage();
  await host.goto('./');
  await host.getByRole('button', { name: 'Host a game' }).click();
  await host.getByText(rule, { exact: true }).click();
  await host.getByRole('button', { name: 'Open room' }).click();
  return { host, code: await roomCode(host) };
}

export async function recordedPlayer(browser: Browser, code: string, name: string): Promise<Page> {
  const context = await recordedContext(browser, PHONE);
  const page = await context.newPage();
  await page.goto(`./join?code=${code}`);
  await page.getByLabel('Your name').fill(name);
  await page.getByRole('button', { name: 'Join room' }).click();
  await expect(buzzButton(page)).toBeVisible();
  return page;
}

export const rows = (page: Page, list: string): Locator =>
  page.getByRole('list', { name: list, exact: true }).getByRole('listitem');

export async function expectText(pages: readonly Page[], text: string): Promise<void> {
  await Promise.all(
    pages.map((page) => expect(page.getByText(text, { exact: true })).toBeVisible()),
  );
}

export async function expectWinner(host: Page, name: string): Promise<void> {
  await expect(status(host).getByRole('heading', { name, exact: true })).toBeVisible();
}

export async function endGame(host: Page, ada: Page, ben: Page): Promise<void> {
  await press(host, 'End game');
  await press(host, 'Press again to end game');
  await expect(status(host)).toContainText('Ada wins');
  await expectText([ada], 'You win!');
  await expectText([ben], 'Ada wins');
}
