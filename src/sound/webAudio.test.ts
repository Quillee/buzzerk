import { describe, expect, it } from 'vitest';
import { SOUND_CUES } from './cues';
import { createWebAudioPort, type AudioContextLike } from './webAudio';

type Param = { readonly calls: string[] } & {
  setValueAtTime: (value: number, time: number) => void;
  linearRampToValueAtTime: (value: number, time: number) => void;
  exponentialRampToValueAtTime: (value: number, time: number) => void;
};

const createParam = (): Param => {
  const calls: string[] = [];
  return {
    calls,
    setValueAtTime: (value, time) => void calls.push(`set:${value}@${time}`),
    linearRampToValueAtTime: (value, time) => void calls.push(`linear:${value}@${time}`),
    exponentialRampToValueAtTime: (value, time) => void calls.push(`exp:${value}@${time}`),
  };
};

type FakeOscillator = {
  type: string;
  frequency: Param;
  started: number[];
  stopped: number[];
  connectedTo: unknown[];
  connect: (target: unknown) => unknown;
  start: (time: number) => void;
  stop: (time: number) => void;
};

type FakeGain = { gain: Param; connectedTo: unknown[]; connect: (target: unknown) => unknown };

type FakeContext = AudioContextLike & {
  state: string;
  resumeCalls: number;
  oscillators: FakeOscillator[];
  gains: FakeGain[];
};

const createContext = (initial = 'running', rejectResume = false): FakeContext => {
  const context: FakeContext = {
    state: initial,
    currentTime: 2,
    destination: { name: 'destination' },
    resumeCalls: 0,
    oscillators: [],
    gains: [],
    resume: () => {
      context.resumeCalls += 1;
      if (rejectResume) return Promise.reject(new Error('blocked'));
      context.state = 'running';
      return Promise.resolve();
    },
    createOscillator: () => {
      const oscillator: FakeOscillator = {
        type: 'sine',
        frequency: createParam(),
        started: [],
        stopped: [],
        connectedTo: [],
        connect: (target) => {
          oscillator.connectedTo.push(target);
          return target;
        },
        start: (time) => void oscillator.started.push(time),
        stop: (time) => void oscillator.stopped.push(time),
      };
      context.oscillators.push(oscillator);
      return oscillator;
    },
    createGain: () => {
      const gain: FakeGain = {
        gain: createParam(),
        connectedTo: [],
        connect: (target) => {
          gain.connectedTo.push(target);
          return target;
        },
      };
      context.gains.push(gain);
      return gain;
    },
  };
  return context;
};

describe('createWebAudioPort', () => {
  it('does not create a context until unlock is called', () => {
    let created = 0;
    createWebAudioPort(() => {
      created += 1;
      return createContext();
    });
    expect(created).toBe(0);
  });

  it('creates the context once and reuses it on later unlocks', () => {
    let created = 0;
    const context = createContext();
    const port = createWebAudioPort(() => {
      created += 1;
      return context;
    });
    expect(port.unlock()).toBe(true);
    expect(port.unlock()).toBe(true);
    expect(created).toBe(1);
  });

  it('resumes a suspended context on unlock and an interrupted one on the next', () => {
    const context = createContext('suspended');
    const port = createWebAudioPort(() => context);
    port.unlock();
    expect(context.resumeCalls).toBe(1);
    context.state = 'interrupted';
    port.unlock();
    expect(context.resumeCalls).toBe(2);
  });

  it('does not resume a running context', () => {
    const context = createContext('running');
    const port = createWebAudioPort(() => context);
    port.unlock();
    port.unlock();
    expect(context.resumeCalls).toBe(0);
  });

  it('swallows a rejected resume', async () => {
    const context = createContext('suspended', true);
    const port = createWebAudioPort(() => context);
    expect(port.unlock()).toBe(true);
    await Promise.resolve();
    expect(context.resumeCalls).toBe(1);
  });

  it('reports no support when the context cannot be created, and retries on the next gesture', () => {
    let attempts = 0;
    const context = createContext();
    const port = createWebAudioPort(() => {
      attempts += 1;
      if (attempts === 1) throw new Error('no audio');
      return context;
    });
    expect(port.unlock()).toBe(false);
    expect(() => port.play('correct')).not.toThrow();
    expect(port.unlock()).toBe(true);
    expect(attempts).toBe(2);
  });

  it('reports no support when there is no AudioContext at all', () => {
    const port = createWebAudioPort(() => null);
    expect(port.unlock()).toBe(false);
    expect(() => port.play('buzzerOpen')).not.toThrow();
  });

  it('plays nothing before the context exists', () => {
    const context = createContext();
    const port = createWebAudioPort(() => context);
    port.play('buzzerOpen');
    expect(context.oscillators).toHaveLength(0);
  });

  it('synthesises every cue with started and stopped oscillators and scheduled gains', () => {
    for (const cue of SOUND_CUES) {
      const context = createContext();
      const port = createWebAudioPort(() => context);
      port.unlock();
      port.play(cue);
      expect(context.oscillators.length).toBeGreaterThan(0);
      expect(context.gains).toHaveLength(context.oscillators.length);
      context.oscillators.forEach((oscillator, index) => {
        expect(oscillator.started).toHaveLength(1);
        expect(oscillator.stopped).toHaveLength(1);
        expect(oscillator.started[0]).toBeGreaterThanOrEqual(context.currentTime);
        expect(oscillator.stopped[0]).toBeGreaterThan(oscillator.started[0] ?? 0);
        expect(oscillator.frequency.calls[0]).toMatch(/^set:\d+/);
        expect(oscillator.connectedTo).toEqual([context.gains[index]]);
        const envelope = context.gains[index]?.gain.calls ?? [];
        expect(envelope[0]).toMatch(/^set:0@/);
        expect(envelope.some((call) => call.startsWith('linear:'))).toBe(true);
        expect(envelope.some((call) => call.startsWith('exp:'))).toBe(true);
        expect(context.gains[index]?.connectedTo).toEqual([context.destination]);
      });
    }
  });

  it('keeps every gain peak gentle', () => {
    for (const cue of SOUND_CUES) {
      const context = createContext();
      const port = createWebAudioPort(() => context);
      port.unlock();
      port.play(cue);
      for (const gain of context.gains) {
        for (const call of gain.gain.calls) {
          const match = /^linear:([\d.]+)@/.exec(call);
          if (match) expect(Number(match[1])).toBeLessThanOrEqual(0.3);
        }
      }
    }
  });

  it('gives each cue a different shape', () => {
    const shapes = SOUND_CUES.map((cue) => {
      const context = createContext();
      const port = createWebAudioPort(() => context);
      port.unlock();
      port.play(cue);
      return JSON.stringify(
        context.oscillators.map((oscillator) => [oscillator.type, oscillator.frequency.calls]),
      );
    });
    expect(new Set(shapes).size).toBe(SOUND_CUES.length);
  });

  it('drops a cue and tries to resume when the context is not running', () => {
    const context = createContext('suspended');
    const port = createWebAudioPort(() => context);
    port.unlock();
    context.state = 'interrupted';
    port.play('correct');
    expect(context.oscillators).toHaveLength(0);
    expect(context.resumeCalls).toBe(2);
  });

  it('swallows an error thrown while building a tone', () => {
    const context = {
      ...createContext(),
      createOscillator: () => {
        throw new Error('boom');
      },
    };
    const port = createWebAudioPort(() => context);
    port.unlock();
    expect(() => port.play('gameOver')).not.toThrow();
  });
});
