import { describe, expect, it } from 'vitest';
import { createBrowserRecovery } from './browserRecovery';

describe('createBrowserRecovery', () => {
  it('injects saved seats and host saves on a secure page', () => {
    const recovery = createBrowserRecovery(true);

    expect(recovery.kind).toBe('on');
    if (recovery.kind !== 'on') return;
    expect(recovery.seats).toBeDefined();
    expect(recovery.host).toBeDefined();
  });

  it('leaves players joining as new and the host unable to resume on an insecure page', () => {
    expect(createBrowserRecovery(false)).toEqual({ kind: 'off' });
  });
});
