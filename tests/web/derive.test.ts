import { describe, expect, it } from 'vitest';
import type { RunStatus, RunSummary } from '../../shared/types';
import { drift, failingStreak, filterRuns, groupWorkflows, median, readings, stripBars } from '../../web/src/lib/derive';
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
