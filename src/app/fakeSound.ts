import { createMemoryStore } from '../recovery/fakePorts';
import { createRecordingAudio } from '../sound/fakeAudio';
import { createAppSound, type AppSound } from './sound';

export function createFakeSound(): AppSound {
  return createAppSound({
    audio: createRecordingAudio(),
    storage: createMemoryStore(),
    foreground: null,
  });
}
