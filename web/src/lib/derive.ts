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
  /** Of the newest finished runs, how many passed only on a later attempt. */
  flake: { retried: number; finished: number; rate: number };
  /** Passes only after retries often enough that a failure here is probably noise. */
  flaky: boolean;
}

const FLAKE_WINDOW = 20;
const FLAKE_MIN = 2;
const FLAKE_RATE = 0.1;

/**
 * How often recent runs needed a retry to pass. The provider lists only the last attempt of a run, so a run whose
 * attempt is above one and that passed is one that failed first. Only the newest hundred runs of a repository are known.
 */
export function flakeOf(runs: RunSummary[]): { retried: number; finished: number; rate: number } {
  const finished = runs.filter((r) => r.status === 'success' || r.status === 'failed').slice(0, FLAKE_WINDOW);
  const retried = finished.filter((r) => r.status === 'success' && r.attempt > 1).length;
  return { retried, finished: finished.length, rate: finished.length ? retried / finished.length : 0 };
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
    const flake = flakeOf(sorted);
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
      flake,
      flaky: flake.retried >= FLAKE_MIN && flake.rate > FLAKE_RATE,
    };
  });
  // What needs a look first: a person is wanted, then failing, then running, then the flaky, then the rest by recency.
  const weight = (row: WorkflowRow) => (row.latest.status === 'waiting' ? 0 : row.failingStreak > 0 ? 1 : row.latest.status === 'running' ? 2 : row.flaky ? 3 : 4);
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
  /** Who started the run. */
  actor?: string;
  /** An exact version, or NO_VERSION for the runs that have none. */
  version?: string;
  text?: string;
}

/** The value of the version filter that picks the runs with no version. */
export const NO_VERSION = '\u0000none';

export function filterRuns(runs: RunSummary[], filter: RunFilter): RunSummary[] {
  const text = filter.text?.trim().toLowerCase();
  return runs.filter(
    (r) =>
      (!filter.status || r.status === filter.status) &&
      (!filter.account || r.accountId === filter.account) &&
      (!filter.repo || r.repoId === filter.repo) &&
      (!filter.workflow || r.workflow === filter.workflow) &&
      (!filter.branch || r.branch === filter.branch) &&
      (!filter.actor || r.actor === filter.actor) &&
      (!filter.version || (filter.version === NO_VERSION ? r.version === null : r.version === filter.version)) &&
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

/** One run's address across accounts and repositories: run ids are only unique inside a repository. */
export const runKey = (run: Pick<RunSummary, 'accountId' | 'repoId' | 'id'>) => `${run.accountId}\u0000${run.repoId}\u0000${run.id}`;

/**
 * The runs whose version differs from the one before them, with that earlier version. "Before" means the next older run of
 * the same workflow on the same branch that has a version: a branch is compared with itself, and a run with no version
 * is skipped rather than counted as a change.
 */
export function versionChanges(runs: RunSummary[]): Map<string, string> {
  const lanes = new Map<string, RunSummary[]>();
  for (const run of runs) {
    const lane = `${run.accountId}\u0000${run.repoId}\u0000${run.workflow}\u0000${run.branch}`;
    const list = lanes.get(lane);
    if (list) list.push(run);
    else lanes.set(lane, [run]);
  }
  const changes = new Map<string, string>();
  for (const list of lanes.values()) {
    const oldestFirst = list.filter((r) => r.version !== null).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
    for (let i = 1; i < oldestFirst.length; i++) {
      if (oldestFirst[i].version !== oldestFirst[i - 1].version) changes.set(runKey(oldestFirst[i]), oldestFirst[i - 1].version as string);
    }
  }
  return changes;
}

/** A SNAPSHOT version on the default branch: a build that is not a release. */
export const isSnapshotOnDefault = (run: Pick<RunSummary, 'version' | 'branch' | 'defaultBranch'>): boolean =>
  run.version !== null && /snapshot/i.test(run.version) && run.branch === run.defaultBranch;

export interface RepoRow {
  key: string;
  accountId: string;
  repoId: string;
  repoName: string;
  provider: RunSummary['provider'];
  defaultBranch: string;
  /** The newest run on the default branch, whatever its result. Null when the repository has not run there. */
  latest: RunSummary | null;
  /** The version the default branch is on: the newest run there that has one. */
  version: string | null;
  workflows: number;
  /** How many of those workflows are failing on the default branch. */
  failing: number;
}

/** One row per repository, to compare them: which version each is on, and how its default branch is doing. By name. */
export function repoRows(runs: RunSummary[]): RepoRow[] {
  const repos = new Map<string, RunSummary[]>();
  for (const run of runs) {
    const key = `${run.accountId}\u0000${run.repoId}`;
    const list = repos.get(key);
    if (list) list.push(run);
    else repos.set(key, [run]);
  }
  return [...repos.entries()]
    .map(([key, list]): RepoRow => {
      const first = list[0];
      const onDefault = list.filter((r) => r.branch === r.defaultBranch).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      const rows = groupWorkflows(list);
      return {
        key,
        accountId: first.accountId,
        repoId: first.repoId,
        repoName: first.repoName,
        provider: first.provider,
        defaultBranch: first.defaultBranch,
        latest: onDefault[0] ?? null,
        version: onDefault.find((r) => r.version !== null)?.version ?? null,
        workflows: rows.length,
        failing: rows.filter((r) => r.failingStreak > 0).length,
      };
    })
    .sort((a, b) => a.repoName.localeCompare(b.repoName));
}
