import { describe, expect, it } from 'vitest';
import type { RunStatus, RunSummary } from '../../shared/types';
import { drift, failingStreak, filterRuns, groupWorkflows, isSnapshotOnDefault, median, NO_VERSION, repoRows, readings, runKey, stripBars, versionChanges } from '../../web/src/lib/derive';
import { count, formatAgo, formatDuration, shortSha } from '../../web/src/lib/format';

let n = 0;
const make = (over: Partial<RunSummary> = {}): RunSummary => ({
  id: String(++n),
  accountId: 'a1',
  repoId: 'o/r',
  repoName: 'o/r',
  provider: 'github',
  workflow: 'ci',
  title: 'Change',
  branch: 'main',
  defaultBranch: 'main',
  sha: 'abcdef123456',
  version: null,
  event: 'push',
  actor: 'ada',
  status: 'success',
  createdAt: new Date(Date.UTC(2026, 11, 1, 10, 0, 0) - n * 60_000).toISOString(),
  startedAt: null,
  durationMs: 60_000,
  attempt: 1,
  url: 'https://x.test',
  ...over,
});
/** Runs newest first, one per given status. */
const series = (statuses: RunStatus[], over: Partial<RunSummary> = {}) => statuses.map((status) => make({ status, ...over }));

describe('format', () => {
  it.each([
    [null, '–'],
    [48_000, '48s'],
    [252_000, '4m 12s'],
    [3_720_000, '1h 02m'],
    [0, '0s'],
  ])('duration %s is %s', (ms, text) => expect(formatDuration(ms)).toBe(text));

  it.each([
    [5, 'just now'],
    [42, '42 s ago'],
    [180, '3 min ago'],
    [7_200, '2 h ago'],
    [90_000, 'yesterday'],
    [259_200, '3 d ago'],
  ])('%i seconds ago reads %s', (seconds, text) => {
    const now = Date.parse('2026-12-08T12:00:00Z');
    expect(formatAgo(new Date(now - seconds * 1000).toISOString(), now)).toBe(text);
  });

  it('shortens a commit and counts in the right number', () => {
    expect(shortSha('abcdef123456')).toBe('abcdef1');
    expect(count(1, 'run')).toBe('1 run');
    expect(count(3, 'run')).toBe('3 runs');
  });
});

describe('median and drift', () => {
  it('takes the middle, or the mean of the two in the middle', () => {
    expect(median([])).toBeNull();
    expect(median([5, 1, 3])).toBe(3);
    expect(median([1, 2, 3, 4])).toBe(2.5);
  });

  it('says nothing about speed with too few passing runs', () => {
    expect(drift(series(Array(11).fill('success')))).toBeNull();
  });

  it('says nothing about a change under 15 percent', () => {
    const runs = [...series(Array(6).fill('success'), { durationMs: 66_000 }), ...series(Array(6).fill('success'), { durationMs: 60_000 })];
    expect(drift(runs)).toBeNull();
  });

  it('reports slower as positive and faster as negative', () => {
    const slower = [...series(Array(6).fill('success'), { durationMs: 90_000 }), ...series(Array(6).fill('success'), { durationMs: 60_000 })];
    expect(drift(slower)).toBeCloseTo(0.5);
    const faster = [...series(Array(6).fill('success'), { durationMs: 30_000 }), ...series(Array(6).fill('success'), { durationMs: 60_000 })];
    expect(drift(faster)).toBeCloseTo(-0.5);
  });

  it('ignores failed runs when timing', () => {
    const runs = [...series(Array(6).fill('success'), { durationMs: 60_000 }), ...series(['failed', 'failed'], { durationMs: 5_000 }), ...series(Array(6).fill('success'), { durationMs: 60_000 })];
    expect(drift(runs)).toBeNull();
  });
});

describe('failing streak', () => {
  it('counts failures in a row on the default branch', () => {
    expect(failingStreak(series(['failed', 'failed', 'success', 'failed']))).toBe(2);
  });
  it('is not broken by a run still going or one that was cancelled', () => {
    expect(failingStreak(series(['running', 'failed', 'cancelled', 'failed', 'success']))).toBe(2);
  });
  it('does not count a feature branch', () => {
    const runs = [make({ status: 'failed', branch: 'feat/x' }), make({ status: 'success' })];
    expect(failingStreak(runs)).toBe(0);
  });
  it('is zero when the last finished run passed', () => {
    expect(failingStreak(series(['success', 'failed']))).toBe(0);
  });
});

describe('workflows', () => {
  it('groups by account, repository and workflow name', () => {
    const rows = groupWorkflows([
      ...series(['success', 'success'], { workflow: 'ci' }),
      ...series(['success'], { workflow: 'deploy' }),
      ...series(['success'], { workflow: 'ci', accountId: 'a2' }),
      ...series(['success'], { workflow: 'ci', repoId: 'o/other', repoName: 'o/other' }),
    ]);
    expect(rows).toHaveLength(4);
    expect(rows.find((r) => r.workflow === 'ci' && r.accountId === 'a1' && r.repoId === 'o/r')!.runs).toHaveLength(2);
  });

  it('puts a run waiting for a person first, then failing, then running, then the rest', () => {
    const rows = groupWorkflows([
      ...series(['success'], { workflow: 'quiet' }),
      ...series(['running'], { workflow: 'busy' }),
      ...series(['failed'], { workflow: 'broken' }),
      ...series(['waiting'], { workflow: 'approval' }),
    ]);
    expect(rows.map((r) => r.workflow)).toEqual(['approval', 'broken', 'busy', 'quiet']);
  });

  it('knows a workflow that passes only on retry', () => {
    const [row] = groupWorkflows([make({ status: 'success', attempt: 2 }), make({ status: 'success' })]);
    expect(row.retriedToPass).toBe(true);
    expect(groupWorkflows(series(['success', 'success']))[0].retriedToPass).toBe(false);
  });

  it('sorts runs newest first whatever order they arrive in', () => {
    const [row] = groupWorkflows([make({ createdAt: '2026-12-01T09:00:00Z', id: 'old' }), make({ createdAt: '2026-12-01T11:00:00Z', id: 'new' })]);
    expect(row.runs.map((r) => r.id)).toEqual(['new', 'old']);
    expect(row.latest.id).toBe('new');
  });

  it('reads the three things that need a look', () => {
    const rows = groupWorkflows([...series(['running'], { workflow: 'a' }), ...series(['waiting'], { workflow: 'b' }), ...series(['failed'], { workflow: 'c' }), ...series(['success'], { workflow: 'd' })]);
    const r = readings(rows);
    expect([r.running, r.waiting, r.failing].map((x) => x.map((w) => w.workflow))).toEqual([['a'], ['b'], ['c']]);
  });
});

describe('filter', () => {
  const runs = [
    make({ status: 'failed', workflow: 'ci', branch: 'main', title: 'Fix rounding', actor: 'ada' }),
    make({ status: 'success', workflow: 'deploy', branch: 'feat/x', title: 'Ship it', actor: 'bob' }),
    make({ status: 'success', workflow: 'ci', branch: 'feat/x', title: 'Tidy', actor: 'bob', accountId: 'a2' }),
  ];
  it('narrows by each field and by words from any of them', () => {
    expect(filterRuns(runs, { status: 'failed' })).toHaveLength(1);
    expect(filterRuns(runs, { workflow: 'ci' })).toHaveLength(2);
    expect(filterRuns(runs, { branch: 'feat/x', account: 'a2' })).toHaveLength(1);
    expect(filterRuns(runs, { text: 'ROUNDING' })).toHaveLength(1);
    expect(filterRuns(runs, { text: 'bob' })).toHaveLength(2);
    expect(filterRuns(runs, {})).toHaveLength(3);
  });
});

describe('strip', () => {
  it('draws oldest to newest, scaled to the longest, with a floor so short runs show', () => {
    const bars = stripBars([make({ durationMs: 10_000 }), make({ durationMs: 100_000 }), make({ durationMs: 1_000 })]);
    expect(bars.map((b) => b.run.durationMs)).toEqual([1_000, 100_000, 10_000]);
    expect(bars[1].height).toBe(1);
    expect(bars[0].height).toBeCloseTo(0.18);
    expect(bars[2].height).toBeCloseTo(0.18);
  });
  it('sizes a run that is still going by how long it has run', () => {
    const now = Date.parse('2026-12-01T10:02:00Z');
    const [bar] = stripBars([make({ status: 'running', durationMs: null, startedAt: '2026-12-01T10:00:00Z' })], 24, now);
    expect(bar.height).toBe(1);
  });
  it('keeps at most the limit', () => {
    expect(stripBars(series(Array(40).fill('success')), 24)).toHaveLength(24);
  });
});

describe('versionChanges', () => {
  const at = (minute: number, over: Partial<RunSummary>) => make({ createdAt: `2026-12-01T10:${String(minute).padStart(2, '0')}:00Z`, ...over });

  it('names the version a run replaced, for the same workflow on the same branch', () => {
    const older = at(1, { version: '1.2.3' });
    const newer = at(2, { version: '1.2.4' });
    const changes = versionChanges([newer, older]);
    expect(changes.get(runKey(newer))).toBe('1.2.3');
    expect(changes.has(runKey(older))).toBe(false);
  });

  it('says nothing when the version stayed the same, even across several runs', () => {
    const runs = [at(3, { version: '1.0.0' }), at(2, { version: '1.0.0' }), at(1, { version: '1.0.0' })];
    expect(versionChanges(runs).size).toBe(0);
  });

  it('reads the runs by time, whatever order they come in', () => {
    const older = at(1, { version: '1.0.0' });
    const newer = at(2, { version: '1.1.0' });
    expect(versionChanges([older, newer]).get(runKey(newer))).toBe('1.0.0');
  });

  it('skips runs with no version when looking for the one before', () => {
    const a = at(1, { version: '1.0.0' });
    const gap = at(2, { version: null });
    const b = at(3, { version: '1.1.0' });
    expect(versionChanges([b, gap, a]).get(runKey(b))).toBe('1.0.0');
    expect(versionChanges([b, gap, a]).has(runKey(gap))).toBe(false);
  });

  it('does not compare a branch with another, or one workflow with another', () => {
    const main = at(1, { version: '1.0.0' });
    const feature = at(2, { version: '2.0.0-rc1', branch: 'feat/x' });
    const other = at(3, { version: '9.9.9', workflow: 'Deploy' });
    expect(versionChanges([other, feature, main]).size).toBe(0);
  });

  it('does not compare two repositories that happen to share a workflow name', () => {
    const a = at(1, { version: '1.0.0', repoId: 'o/a' });
    const b = at(2, { version: '2.0.0', repoId: 'o/b' });
    expect(versionChanges([b, a]).size).toBe(0);
  });
});

describe('isSnapshotOnDefault', () => {
  it('is true for a SNAPSHOT version on the default branch, in any case', () => {
    expect(isSnapshotOnDefault(make({ version: '1.2.0-SNAPSHOT' }))).toBe(true);
    expect(isSnapshotOnDefault(make({ version: '1.2.0-snapshot' }))).toBe(true);
  });
  it('is false for a release, no version, or a feature branch', () => {
    expect(isSnapshotOnDefault(make({ version: '1.2.0' }))).toBe(false);
    expect(isSnapshotOnDefault(make({ version: null }))).toBe(false);
    expect(isSnapshotOnDefault(make({ version: '1.2.0-SNAPSHOT', branch: 'feat/x' }))).toBe(false);
  });
});

describe('filterRuns by branch, person and version', () => {
  const runs = [
    make({ branch: 'main', actor: 'ada', version: '1.0.0' }),
    make({ branch: 'feat/x', actor: 'bob', version: '1.1.0-SNAPSHOT' }),
    make({ branch: 'main', actor: 'bob', version: null }),
  ];
  it('keeps the runs on one branch', () => expect(filterRuns(runs, { branch: 'main' })).toHaveLength(2));
  it('keeps the runs one person started', () => expect(filterRuns(runs, { actor: 'bob' }).map((r) => r.branch)).toEqual(['feat/x', 'main']));
  it('keeps the runs for one version exactly', () => {
    expect(filterRuns(runs, { version: '1.0.0' })).toHaveLength(1);
    expect(filterRuns(runs, { version: '1.0' })).toHaveLength(0);
  });
  it('can ask for the runs that have no version', () => expect(filterRuns(runs, { version: NO_VERSION })).toHaveLength(1));
  it('combines them', () => expect(filterRuns(runs, { branch: 'main', actor: 'bob' })).toHaveLength(1));
});

describe('flaky workflows', () => {
  /** Runs newest first. A "retry" is a run that passed only on its second attempt. */
  const history = (spec: ('ok' | 'retry' | 'fail')[]) => spec.map((kind) => make(kind === 'ok' ? { status: 'success' } : kind === 'retry' ? { status: 'success', attempt: 2 } : { status: 'failed' }));

  it('counts the finished runs that needed a retry to pass', () => {
    const row = groupWorkflows(history(['ok', 'retry', 'ok', 'retry', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok']))[0];
    expect(row.flake).toEqual({ retried: 2, finished: 10, rate: 0.2 });
    expect(row.flaky).toBe(true);
  });

  it('is not flaky after one retry, which happens to everyone', () => {
    const row = groupWorkflows(history(['ok', 'retry', 'ok', 'ok', 'ok', 'ok']))[0];
    expect(row.flake.retried).toBe(1);
    expect(row.flaky).toBe(false);
  });

  it('is not flaky when retries are rare among many runs', () => {
    const row = groupWorkflows(history(['retry', ...Array(13).fill('ok'), 'retry', ...Array(5).fill('ok')]))[0];
    expect(row.flake.retried).toBe(2);
    expect(row.flake.finished).toBe(20);
    expect(row.flaky).toBe(false);
  });

  it('looks only at the newest twenty finished runs, and ignores runs that are still going or were cancelled', () => {
    const old = history(Array(5).fill('retry'));
    const recent = [...history(Array(20).fill('ok')), make({ status: 'running' }), make({ status: 'cancelled' })];
    const row = groupWorkflows([...recent, ...old.map((r) => ({ ...r, createdAt: '2020-01-01T00:00:00Z' }))])[0];
    expect(row.flake.finished).toBe(20);
    expect(row.flake.retried).toBe(0);
  });

  it('does not count a run that failed after a retry as one that needed it to pass', () => {
    const row = groupWorkflows([make({ status: 'failed', attempt: 3 }), make({ status: 'failed', attempt: 2 })])[0];
    expect(row.flake.retried).toBe(0);
  });

  it('has no rate when nothing has finished', () => {
    const row = groupWorkflows([make({ status: 'running' })])[0];
    expect(row.flake).toEqual({ retried: 0, finished: 0, rate: 0 });
    expect(row.flaky).toBe(false);
  });

  it('puts a flaky workflow after the ones that need a look now, and ahead of the quiet ones', () => {
    const quiet = history(['ok', 'ok', 'ok']).map((r) => ({ ...r, workflow: 'quiet', createdAt: '2026-12-02T10:00:00Z' }));
    const flaky = history(['ok', 'retry', 'retry', 'ok']).map((r) => ({ ...r, workflow: 'flaky', createdAt: '2026-12-01T10:00:00Z' }));
    const failing = [make({ status: 'failed', workflow: 'failing', createdAt: '2026-11-01T10:00:00Z' })];
    expect(groupWorkflows([...quiet, ...flaky, ...failing]).map((r) => r.workflow)).toEqual(['failing', 'flaky', 'quiet']);
  });
});

describe('repoRows', () => {
  const at = (minute: number, over: Partial<RunSummary>) => make({ createdAt: `2026-12-01T10:${String(minute).padStart(2, '0')}:00Z`, ...over });

  it('has one row per repository, with the version its default branch is on and its newest run there', () => {
    const rows = repoRows([
      at(3, { repoId: 'o/api', repoName: 'o/api', version: '2.1.0', status: 'failed' }),
      at(2, { repoId: 'o/api', repoName: 'o/api', version: '2.0.0' }),
      at(1, { repoId: 'o/web', repoName: 'o/web', version: '5.0.0' }),
    ]);
    expect(rows.map((r) => [r.repoName, r.version, r.latest?.status])).toEqual([['o/api', '2.1.0', 'failed'], ['o/web', '5.0.0', 'success']]);
  });

  it('reads the default branch only, so a feature branch does not change the version shown', () => {
    const [row] = repoRows([at(2, { version: '9.9.9-rc', branch: 'feat/x' }), at(1, { version: '1.0.0' })]);
    expect(row.version).toBe('1.0.0');
    expect(row.latest?.branch).toBe('main');
  });

  it('takes the newest version it knows when the newest run has none', () => {
    const [row] = repoRows([at(2, { version: null }), at(1, { version: '1.0.0' })]);
    expect(row.version).toBe('1.0.0');
    expect(row.latest?.version).toBeNull();
  });

  it('has no version and no latest run for a repository that has only run on other branches', () => {
    const [row] = repoRows([at(1, { branch: 'feat/x', version: '1.0.0' })]);
    expect(row.version).toBeNull();
    expect(row.latest).toBeNull();
  });

  it('counts the workflows and how many of them are failing', () => {
    const [row] = repoRows([at(3, { workflow: 'ci', status: 'failed' }), at(2, { workflow: 'lint' }), at(1, { workflow: 'deploy' })]);
    expect(row.workflows).toBe(3);
    expect(row.failing).toBe(1);
  });

  it('keeps two accounts apart when they have a repository of the same name', () => {
    expect(repoRows([at(2, { accountId: 'a1' }), at(1, { accountId: 'a2' })])).toHaveLength(2);
  });

  it('lists the repositories by name', () => {
    expect(repoRows([at(1, { repoId: 'o/b', repoName: 'o/b' }), at(2, { repoId: 'o/a', repoName: 'o/a' })]).map((r) => r.repoName)).toEqual(['o/a', 'o/b']);
  });
});
