import { describe, expect, it } from 'vitest';
import { buildJoinUrl } from './joinUrl';

describe('buildJoinUrl', () => {
  it('joins the host and base path without the protocol', () => {
    expect(buildJoinUrl('example.github.io', '/buzzerk/')).toBe('example.github.io/buzzerk/join');
  });

  it('adds the missing trailing slash to the base path', () => {
    expect(buildJoinUrl('localhost:5173', '/')).toBe('localhost:5173/join');
    expect(buildJoinUrl('example.com', '/app')).toBe('example.com/app/join');
  });
});
