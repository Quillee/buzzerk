import { describe, expect, it } from 'vitest';
import { createMemoryStore } from '../recovery/fakePorts';
import { createSoundEngine, type ForegroundSource } from './engine';
import { createRecordingAudio } from './fakeAudio';
import { createMuteStore } from './muteStore';

const setup = (audio = createRecordingAudio()) => {
  const storage = createMemoryStore();
  const mute = createMuteStore(storage);
  const engine = createSoundEngine({ audio, mute });
  return { audio, storage, mute, engine };
};

type Listeners = Map<string, () => void>;

const createForeground = () => {
  const documentListeners: Listeners = new Map();
  const windowListeners: Listeners = new Map();
  const document = {
    visibilityState: 'hidden',
    addEventListener: (type: string, listener: () => void) =>
      void documentListeners.set(type, listener),
    removeEventListener: (type: string) => void documentListeners.delete(type),
  };
  const window = {
    addEventListener: (type: string, listener: () => void) =>
      void windowListeners.set(type, listener),
    removeEventListener: (type: string) => void windowListeners.delete(type),
  };
  const source: ForegroundSource = { document, window };
  return {
    source,
    documentListeners,
    windowListeners,
    show: () => {
      document.visibilityState = 'visible';
      documentListeners.get('visibilitychange')?.();
    },
    hide: () => {
      document.visibilityState = 'hidden';
      documentListeners.get('visibilitychange')?.();
    },
    pageShow: () => windowListeners.get('pageshow')?.(),
  };
};

const setupForeground = () => {
  const audio = createRecordingAudio();
  const foreground = createForeground();
  const engine = createSoundEngine({
    audio,
    mute: createMuteStore(createMemoryStore()),
    foreground: foreground.source,
  });
  return { audio, foreground, engine };
};

describe('createSoundEngine foreground', () => {
  it('resumes the audio when the page becomes visible again', () => {
    const { audio, foreground, engine } = setupForeground();
    engine.unlock();
    foreground.hide();
    expect(audio.resumeCalls).toBe(0);
    foreground.show();
    expect(audio.resumeCalls).toBe(1);
  });

  it('resumes the audio on pageshow', () => {
    const { audio, foreground, engine } = setupForeground();
    engine.unlock();
    foreground.pageShow();
    expect(audio.resumeCalls).toBe(1);
  });

  it('does nothing in the foreground before the first unlock', () => {
    const { audio, foreground } = setupForeground();
    foreground.show();
    foreground.pageShow();
    expect(audio.resumeCalls).toBe(0);
    expect(audio.unlockCalls).toBe(0);
  });

  it('stays armed when the foreground resume fails, so the next gesture resumes', () => {
    const { audio, foreground, engine } = setupForeground();
    engine.unlock();
    audio.setFailing(true);
    expect(() => foreground.show()).not.toThrow();
    audio.setFailing(false);
    engine.unlock();
    expect(audio.unlockCalls).toBe(2);
    foreground.show();
    expect(audio.resumeCalls).toBe(1);
  });

  it('stops listening after dispose', () => {
    const { audio, foreground, engine } = setupForeground();
    engine.unlock();
    engine.dispose();
    expect(foreground.documentListeners.size).toBe(0);
    expect(foreground.windowListeners.size).toBe(0);
    foreground.show();
    expect(audio.resumeCalls).toBe(0);
  });
});

describe('createSoundEngine', () => {
  it('is not unlocked while the audio is suspended or interrupted', () => {
    const { audio, engine } = setup();
    engine.unlock();
    audio.setRunning(false);
    expect(engine.isUnlocked()).toBe(false);
    audio.setRunning(true);
    expect(engine.isUnlocked()).toBe(true);
  });

  it('sequences the cues of one change, each after the one before', () => {
    const { audio, engine } = setup();
    engine.unlock();
    engine.play(['wrong', 'buzzerOpen']);
    const [first, second] = audio.played;
    expect(first?.delay).toBe(0);
    expect(second?.delay).toBeGreaterThanOrEqual(0.44);
  });

  it('starts locked', () => {
    expect(setup().engine.isUnlocked()).toBe(false);
  });

  it('drops cues asked for before unlock, and does not replay them later', () => {
    const { audio, engine } = setup();
    engine.play(['buzzerOpen', 'buzzWon']);
    engine.unlock();
    expect(audio.played).toEqual([]);
    engine.play(['correct']);
    expect(audio.played.map((entry) => entry.cue)).toEqual(['correct']);
  });

  it('unlocks on the first gesture and plays cues in order', () => {
    const { audio, engine } = setup();
    engine.unlock();
    expect(engine.isUnlocked()).toBe(true);
    engine.play(['wrong', 'buzzerOpen']);
    expect(audio.played.map((entry) => entry.cue)).toEqual(['wrong', 'buzzerOpen']);
  });

  it('records when each cue was asked for, relative to unlock calls', () => {
    const { audio, engine } = setup();
    engine.play(['buzzerOpen']);
    engine.unlock();
    engine.play(['correct']);
    engine.unlock();
    engine.play(['gameOver']);
    expect(audio.log).toEqual([
      { kind: 'unlock' },
      { kind: 'play', cue: 'correct', delay: 0 },
      { kind: 'unlock' },
      { kind: 'play', cue: 'gameOver', delay: 0 },
    ]);
  });

  it('sends nothing to the audio port while muted', () => {
    const { audio, engine, mute } = setup();
    engine.unlock();
    mute.getState().setMuted(true);
    engine.play(['correct', 'gameOver']);
    expect(audio.played).toEqual([]);
    mute.getState().setMuted(false);
    engine.play(['correct']);
    expect(audio.played).toHaveLength(1);
  });

  it('still unlocks while muted, so unmuting later sounds at once', () => {
    const { audio, engine, mute } = setup();
    mute.getState().setMuted(true);
    engine.unlock();
    expect(engine.isUnlocked()).toBe(true);
    mute.getState().setMuted(false);
    engine.play(['buzzWon']);
    expect(audio.played.map((entry) => entry.cue)).toEqual(['buzzWon']);
  });

  it('asks the audio port to unlock on every gesture so a suspended context resumes', () => {
    const { audio, engine } = setup();
    engine.unlock();
    engine.unlock();
    engine.unlock();
    expect(audio.unlockCalls).toBe(3);
  });

  it('stays locked and silent when the audio port reports no support', () => {
    const { audio, engine } = setup(createRecordingAudio({ supported: false }));
    engine.unlock();
    expect(engine.isUnlocked()).toBe(false);
    engine.play(['correct']);
    expect(audio.played).toEqual([]);
  });

  it('survives an audio port that throws on unlock or play', () => {
    const { audio, engine } = setup(createRecordingAudio({ failing: true }));
    expect(() => engine.unlock()).not.toThrow();
    expect(engine.isUnlocked()).toBe(false);
    audio.setFailing(false);
    engine.unlock();
    audio.setFailing(true);
    expect(() => engine.play(['correct', 'wrong'])).not.toThrow();
  });

  it('keeps playing later cues after one cue fails', () => {
    const { audio, engine } = setup(createRecordingAudio({ failingCues: ['buzzWon'] }));
    engine.unlock();
    engine.play(['buzzWon', 'correct']);
    expect(audio.played.map((entry) => entry.cue)).toEqual(['correct']);
  });

  it('works for the page when storage is unavailable', () => {
    const storage = createMemoryStore();
    storage.setBroken(true);
    const audio = createRecordingAudio();
    const mute = createMuteStore(storage);
    const engine = createSoundEngine({ audio, mute });
    engine.unlock();
    engine.play(['correct']);
    expect(audio.played).toHaveLength(1);
    mute.getState().toggle();
    engine.play(['correct']);
    expect(audio.played).toHaveLength(1);
  });

  it('honours a mute saved before the page loaded', () => {
    const storage = createMemoryStore();
    createMuteStore(storage).getState().setMuted(true);
    const audio = createRecordingAudio();
    const engine = createSoundEngine({ audio, mute: createMuteStore(storage) });
    engine.unlock();
    engine.play(['correct']);
    expect(audio.played).toEqual([]);
  });

  it('ignores an empty cue list', () => {
    const { audio, engine } = setup();
    engine.unlock();
    engine.play([]);
    expect(audio.played).toEqual([]);
  });
});
