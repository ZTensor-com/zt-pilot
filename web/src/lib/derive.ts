import type { RunStatus, RunSummary } from '../../../shared/types';

export interface WorkflowRow {
  key: string;
  accountId: string;
  repoId: string;
  repoName: string;
  provider: RunSummary['provider'];
  workflow: string;
  /** Newest first. */
  runs: RunSummary[];
  latest: RunSummary;
  counts: Record<RunStatus, number>;
  /** Median time of the runs that passed. */
  medianMs: number | null;
  /** How much slower (positive) or faster (negative) the recent passing runs are than the ones before, as a fraction. Null when there is too little to say. */
  drift: number | null;
  /** How many runs in a row failed on the default branch, newest first. */
  failingStreak: number;
  /** At least one of the last ten runs passed only on a later attempt. */
  retriedToPass: boolean;
}

export const FINISHED: RunStatus[] = ['success', 'failed', 'cancelled', 'skipped'];
export const ACTIVE: RunStatus[] = ['queued', 'running', 'waiting'];

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

const emptyCounts = (): Record<RunStatus, number> => ({ queued: 0, running: 0, waiting: 0, success: 0, failed: 0, cancelled: 0, skipped: 0 });

const DRIFT_WINDOW = 6;
const DRIFT_FLOOR = 0.15;

export function drift(runs: RunSummary[]): number | null {
  const times = runs.filter((r) => r.status === 'success' && r.durationMs !== null).map((r) => r.durationMs as number);
  if (times.length < DRIFT_WINDOW * 2) return null;
  const recent = median(times.slice(0, DRIFT_WINDOW))!;
  const before = median(times.slice(DRIFT_WINDOW, DRIFT_WINDOW * 2))!;
  if (before <= 0) return null;
  const change = (recent - before) / before;
  return Math.abs(change) >= DRIFT_FLOOR ? change : null;
}

/** Consecutive failures on the default branch, newest first, ignoring runs that are still going or were cancelled. */
export function failingStreak(runs: RunSummary[]): number {
  let streak = 0;
  for (const run of runs) {
    if (run.branch !== run.defaultBranch) continue;
    if (run.status === 'failed') streak++;
    else if (run.status === 'success') break;
  }
  return streak;
}

export function groupWorkflows(runs: RunSummary[]): WorkflowRow[] {
  const groups = new Map<string, RunSummary[]>();
  for (const run of runs) {
    const key = `${run.accountId}\u0000${run.repoId}\u0000${run.workflow}`;
    const list = groups.get(key);
    if (list) list.push(run);
    else groups.set(key, [run]);
  }
  const rows = [...groups.entries()].map(([key, list]): WorkflowRow => {
    const sorted = [...list].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    const counts = emptyCounts();
    for (const run of sorted) counts[run.status]++;
    const passed = sorted.filter((r) => r.status === 'success' && r.durationMs !== null).map((r) => r.durationMs as number);
    const first = sorted[0];
    return {
      key,
      accountId: first.accountId,
      repoId: first.repoId,
      repoName: first.repoName,
      provider: first.provider,
      workflow: first.workflow,
      runs: sorted,
      latest: first,
      counts,
      medianMs: median(passed),
      drift: drift(sorted),
      failingStreak: failingStreak(sorted),
      retriedToPass: sorted.slice(0, 10).some((r) => r.attempt > 1 && r.status === 'success'),
    };
  });
  // What needs a look first: a person is wanted, then failing, then running, then the rest by recency.
  const weight = (row: WorkflowRow) => (row.latest.status === 'waiting' ? 0 : row.failingStreak > 0 ? 1 : row.latest.status === 'running' ? 2 : 3);
  return rows.sort((a, b) => weight(a) - weight(b) || Date.parse(b.latest.createdAt) - Date.parse(a.latest.createdAt));
}

export interface Readings {
  running: WorkflowRow[];
  waiting: WorkflowRow[];
  failing: WorkflowRow[];
}

export function readings(rows: WorkflowRow[]): Readings {
  return {
    running: rows.filter((r) => r.latest.status === 'running'),
    waiting: rows.filter((r) => r.latest.status === 'waiting'),
    failing: rows.filter((r) => r.failingStreak > 0),
  };
}

export interface RunFilter {
  status?: RunStatus;
  account?: string;
  repo?: string;
  workflow?: string;
  branch?: string;
  text?: string;
}

export function filterRuns(runs: RunSummary[], filter: RunFilter): RunSummary[] {
  const text = filter.text?.trim().toLowerCase();
  return runs.filter(
    (r) =>
      (!filter.status || r.status === filter.status) &&
      (!filter.account || r.accountId === filter.account) &&
      (!filter.repo || r.repoId === filter.repo) &&
      (!filter.workflow || r.workflow === filter.workflow) &&
      (!filter.branch || r.branch === filter.branch) &&
      (!text || [r.title, r.branch, r.actor, r.workflow, r.repoName, r.sha].some((field) => field.toLowerCase().includes(text))),
  );
}

/** Bars for the ledger's strip: oldest to newest, each as tall as it ran long, relative to the longest. */
export function stripBars(runs: RunSummary[], limit = 24, now = Date.now()): { run: RunSummary; height: number }[] {
  const recent = runs.slice(0, limit).reverse();
  const times = recent.map((r) => r.durationMs ?? (r.startedAt ? now - Date.parse(r.startedAt) : 0));
  const longest = Math.max(1, ...times);
  return recent.map((run, i) => ({ run, height: Math.min(1, Math.max(0.18, times[i] / longest)) }));
}
