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

export interface Notice {
  title: string;
  body: string;
  /** Where in the app a click should go. Always starts with a single slash. */
  path: string;
}

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** What the page asked to show as a system notification, made safe: text cut short, and a click can only go to a page of this app. */
export function cleanNotice(input: unknown): Notice | null {
  if (!input || typeof input !== 'object') return null;
  const { title, body, path } = input as Record<string, unknown>;
  if (typeof title !== 'string' || !title.trim()) return null;
  if (body !== undefined && typeof body !== 'string') return null;
  const inApp = typeof path === 'string' && /^\/(?!\/)[^\s\\]*$/.test(path) && path.length <= 400;
  return { title: cut(title.trim(), 120), body: cut((body ?? '').trim(), 240), path: inApp ? (path as string) : '/' };
}

/** The number for the Dock icon: a whole number up to a few hundred, else nothing. */
export function cleanBadge(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 999 ? value : 0;
}
