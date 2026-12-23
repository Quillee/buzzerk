import { describe, expect, it } from 'vitest';
import { verdictWords, winnersText } from './gameText';

describe('winnersText', () => {
  it.each([
    [[], 'No winner this time'],
    [['Ada'], 'Ada wins'],
    [['Ada', 'Ben'], 'Ada and Ben win'],
    [['Ada', 'Ben', 'Cat'], 'Ada, Ben and Cat win'],
  ])('names %j', (names, text) => {
    expect(winnersText(names)).toBe(text);
  });
});

describe('verdictWords', () => {
  it('describes both verdicts', () => {
    expect(verdictWords('correct')).toBe('answered correctly');
    expect(verdictWords('incorrect')).toBe('answered incorrectly');
  });
});
