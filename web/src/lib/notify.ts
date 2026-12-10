import type { Activity, RunSummary } from '../../../shared/types';
import { groupWorkflows, type WorkflowRow } from './derive';
import { runPath } from './links';

/** How much to be told: nothing, only what needs a person, or every result. */
export type NotifyLevel = 'off' | 'important' | 'all';
export const NOTIFY_KEY = 'zt-pilot-notifications';

export const isLevel = (value: unknown): value is NotifyLevel => value === 'off' || value === 'important' || value === 'all';

export type RunEventKind = 'failed' | 'waiting' | 'passed';
export interface RunEvent {
  kind: RunEventKind;
  run: RunSummary;
}
export interface Notice {
  title: string;
  body: string;
  path: string;
}

const keyOf = (run: RunSummary) => `${run.accountId}\u0000${run.repoId}\u0000${run.id}`;
const kindOf = (run: RunSummary): RunEventKind | null => (run.status === 'failed' ? 'failed' : run.status === 'waiting' ? 'waiting' : run.status === 'success' ? 'passed' : null);

/**
 * What changed between two looks at the activity, worth telling a person about at this level.
 * A run is news when it has a new result: it was going and has ended, it now waits for approval, it was retried,
 * or it appeared since the last look and has already ended. The very first look is never news.
 */
export function runEvents(previous: Pick<Activity, 'runs' | 'fetchedAt'> | undefined, next: Pick<Activity, 'runs' | 'fetchedAt'>, level: NotifyLevel): RunEvent[] {
  if (!previous || level === 'off') return [];
  const seen = new Map(previous.runs.map((run) => [keyOf(run), run]));
  const since = Date.parse(previous.fetchedAt);
  const events: RunEvent[] = [];
  let rows: Map<string, WorkflowRow> | undefined;
  /** A failure in a workflow that often fails and passes on a retry is noise until it fails twice in a row. */
  const noise = (run: RunSummary) => {
    rows ??= new Map(groupWorkflows(next.runs).map((row) => [`${row.accountId}\u0000${row.repoId}\u0000${row.workflow}`, row]));
    const row = rows.get(`${run.accountId}\u0000${run.repoId}\u0000${run.workflow}`);
    return Boolean(row?.flaky && row.failingStreak < 2);
  };
  for (const run of next.runs) {
    const kind = kindOf(run);
    if (!kind) continue;
    const old = seen.get(keyOf(run));
    if (old ? old.status === run.status && old.attempt === run.attempt : !(Date.parse(run.createdAt) >= since)) continue;
    if (level === 'important' && !(kind === 'waiting' || (kind === 'failed' && run.branch === run.defaultBranch && !noise(run)))) continue;
    events.push({ kind, run });
  }
  return events;
}

const FLOOD = 3;
const TITLE = { failed: 'Failed', waiting: 'Needs approval', passed: 'Passed' } as const;

/** The notifications to show for some events: one each, or one summary when there are too many to read. */
export function noticesFor(events: RunEvent[]): Notice[] {
  if (events.length === 0) return [];
  if (events.length > FLOOD) {
    const tally = (['failed', 'waiting', 'passed'] as const)
      .map((kind) => [kind, events.filter((e) => e.kind === kind).length] as const)
      .filter(([, n]) => n > 0)
      .map(([kind, n]) => `${n} ${kind === 'waiting' ? 'waiting' : kind}`);
    return [{ title: `${events.length} runs finished`, body: tally.join(', '), path: '/activity' }];
  }
  return events.map(({ kind, run }) => ({
    title: `${TITLE[kind]}: ${run.repoName}`,
    body: [`${run.workflow} on ${run.branch}`, kind === 'failed' && run.failure ? `Failed in ${run.failure.job}${run.failure.step ? ` › ${run.failure.step}` : ''}` : '', run.title, run.version].filter(Boolean).join(' · '),
    path: runPath(run),
  }));
}

/** The number on the Dock icon: workflows failing on their default branch, plus runs that wait for someone. */
export function badgeCount(runs: RunSummary[]): number {
  return groupWorkflows(runs).filter((row) => row.failingStreak > 0 || row.latest.status === 'waiting').length;
}
