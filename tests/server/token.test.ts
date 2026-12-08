import { describe, expect, it } from 'vitest';
import { tokensMatch } from '../../server/token';

describe('tokensMatch', () => {
  it('matches the same token', () => expect(tokensMatch('abc', 'abc')).toBe(true));
  it('refuses a different token of the same length', () => expect(tokensMatch('abc', 'abd')).toBe(false));
  it('refuses a token of another length', () => {
    expect(tokensMatch('abc', 'abcd')).toBe(false);
    expect(tokensMatch('abc', 'ab')).toBe(false);
  });
  it('refuses nothing at all', () => {
    expect(tokensMatch('abc', undefined)).toBe(false);
    expect(tokensMatch('abc', '')).toBe(false);
  });
  it('never matches when the expected token is empty', () => {
    expect(tokensMatch('', '')).toBe(false);
    expect(tokensMatch('', undefined)).toBe(false);
  });
});
