import type { KeyValueStore } from '../recovery/ports';
import { createLocalStore } from '../recovery/browserPorts';
import type { AudioPort } from '../sound/audioPort';
import { createSoundEngine, type ForegroundSource, type SoundEngine } from '../sound/engine';
import { createMuteStore, type MuteStore } from '../sound/muteStore';
import { createBrowserAudioContext, createWebAudioPort } from '../sound/webAudio';

export type AppSound = {
  readonly engine: SoundEngine;
  readonly mute: MuteStore;
};

type AppSoundOptions = {
  readonly audio: AudioPort;
  readonly storage: KeyValueStore;
  readonly foreground?: ForegroundSource | null;
};

export function createAppSound({ audio, storage, foreground }: AppSoundOptions): AppSound {
  const mute = createMuteStore(storage);
  const engine =
    foreground === undefined
      ? createSoundEngine({ audio, mute })
      : createSoundEngine({ audio, mute, foreground });
  return { engine, mute };
}

export function createBrowserSound(): AppSound {
  return createAppSound({
    audio: createWebAudioPort(() => createBrowserAudioContext()),
    storage: createLocalStore(),
  });
}
