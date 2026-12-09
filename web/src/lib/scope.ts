/** Which account the whole app is looking at: one account's id, or nothing for all of them. */
export const SCOPE_KEY = 'zt-pilot-account';

export function readScope(): string | undefined {
  try {
    return window.localStorage.getItem(SCOPE_KEY) || undefined;
  } catch {
    return undefined;
  }
}

export function writeScope(accountId: string | undefined): void {
  try {
    if (accountId) window.localStorage.setItem(SCOPE_KEY, accountId);
    else window.localStorage.removeItem(SCOPE_KEY);
  } catch {
    // Private browsing may refuse to store it; the choice still holds until the page closes.
  }
}
