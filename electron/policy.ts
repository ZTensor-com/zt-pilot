import { randomBytes } from 'node:crypto';

/** The secret the app's window uses to talk to its own server. Made fresh at every launch. */
export const newToken = (): string => randomBytes(32).toString('base64url');

const parse = (value: string): URL | undefined => {
  try {
    return new URL(value);
  } catch {
    return undefined;
  }
};

/** Whether an address is inside the app, so the window may stay on it. */
export function isAppUrl(url: string, origin: string): boolean {
  const target = parse(url);
  const own = parse(origin);
  return Boolean(target && own && target.origin !== 'null' && target.origin === own.origin);
}

/** Whether an address may be handed to the system browser: https only, and no credentials in it. */
export function isSafeExternal(url: string): boolean {
  const target = parse(url);
  return Boolean(target && target.protocol === 'https:' && !target.username && !target.password);
}
