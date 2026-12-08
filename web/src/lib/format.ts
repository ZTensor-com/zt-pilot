/** How long, as a person says it: 48s, 4m 12s, 1h 02m. */
export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '–';
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, '0')}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${String(minutes % 60).padStart(2, '0')}m`;
}

/** How long ago, in words: just now, 3 min ago, 5 h ago, yesterday, 4 d ago, then the date. */
export function formatAgo(iso: string | null | undefined, now: number): string {
  if (!iso) return '–';
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return '–';
  const seconds = Math.round((now - then) / 1000);
  if (seconds < 10) return 'just now';
  if (seconds < 60) return `${seconds} s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'yesterday';
  if (days < 8) return `${days} d ago`;
  return new Date(then).toLocaleDateString('en', { month: 'short', day: 'numeric' });
}

/** A moment with the date and the time to the second, for the places that must be exact. */
export function formatMoment(iso: string | null | undefined): string {
  if (!iso) return '–';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '–';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export const shortSha = (sha: string) => sha.slice(0, 7);

export const STATUS_WORD = {
  queued: 'Queued',
  running: 'Running',
  waiting: 'Waiting',
  success: 'Passed',
  failed: 'Failed',
  cancelled: 'Cancelled',
  skipped: 'Skipped',
} as const;

export const PROVIDER_WORD = { github: 'GitHub', gitlab: 'GitLab' } as const;

/** "1 run", "3 runs". */
export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
