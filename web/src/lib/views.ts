/** Saved views: a name for a set of filters on the Activity page, kept on this device. */
export const VIEWS_KEY = 'zt-pilot-views';
export const MAX_VIEWS = 30;
const LONGEST_NAME = 40;

export interface SavedView {
  name: string;
  /** The page's search string for the filters: `branch=main&status=failed`. */
  query: string;
}

/** The filters the page can be narrowed by, and the view that holds them. Anything else in the address is not part of a view. */
const KEYS = ['account', 'branch', 'person', 'q', 'repo', 'status', 'version', 'view', 'workflow'] as const;

/** The filters in a page address as one stable string: known ones only, empty ones dropped, in a fixed order. */
export function queryOf(params: URLSearchParams): string {
  const out = new URLSearchParams();
  for (const key of KEYS) {
    const value = params.get(key);
    if (value) out.set(key, value);
  }
  return out.toString();
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function readViews(): SavedView[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(VIEWS_KEY) ?? 'null');
    if (!Array.isArray(parsed)) return [];
    const views: SavedView[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const { name, query } = item as Record<string, unknown>;
      if (typeof name !== 'string' || typeof query !== 'string' || !name.trim()) continue;
      views.push({ name: name.trim().slice(0, LONGEST_NAME), query: queryOf(new URLSearchParams(query)) });
      if (views.length === MAX_VIEWS) break;
    }
    return views;
  } catch {
    return [];
  }
}

function write(views: SavedView[]): boolean {
  try {
    window.localStorage.setItem(VIEWS_KEY, JSON.stringify(views));
    return true;
  } catch {
    return false;
  }
}

/** Saves a view, replacing one of the same name. False when there is nothing to save, or no room for another. */
export function saveView(name: string, query: string): boolean {
  const clean = name.trim().slice(0, LONGEST_NAME);
  const filters = queryOf(new URLSearchParams(query));
  if (!clean || !filters) return false;
  const views = readViews();
  const at = views.findIndex((v) => same(v.name, clean));
  if (at >= 0) views[at] = { name: clean, query: filters };
  else if (views.length >= MAX_VIEWS) return false;
  else views.push({ name: clean, query: filters });
  return write(views);
}

export function deleteView(name: string): void {
  write(readViews().filter((v) => !same(v.name, name)));
}
