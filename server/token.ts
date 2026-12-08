import { createHash, timingSafeEqual } from 'node:crypto';

const digest = (value: string) => createHash('sha256').update(value).digest();

/**
 * Whether the token a request brought is the one the app made. Both sides are hashed first so the comparison takes
 * the same time whatever their lengths, and an empty token never matches, even against an empty one.
 */
export function tokensMatch(expected: string, given: string | undefined): boolean {
  if (!expected || !given) return false;
  return timingSafeEqual(digest(expected), digest(given));
}
