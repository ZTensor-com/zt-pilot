import { describe, expect, it } from 'vitest';
import type { RunSummary } from '../../shared/types';
import { badgeCount, noticesFor, runEvents } from '../../web/src/lib/notify';

let n = 0;
const make = (over: Partial<RunSummary> = {}): RunSummary => ({
  id: String(++n),
  accountId: 'a1',
  repoId: 'o/r',
  repoName: 'o/r',
  provider: 'github',
  workflow: 'CI',
  title: 'Fix the thing',
  branch: 'main',
  defaultBranch: 'main',
  sha: 'abcdef1234567',
  version: null,
  event: 'push',
  actor: 'ada',
  status: 'success',
  createdAt: '2026-12-09T10:00:00Z',
  startedAt: null,
  durationMs: 1000,
  attempt: 1,
  url: 'https://x.test',
  ...over,
});
const before = { runs: [] as RunSummary[], fetchedAt: '2026-12-09T10:00:00Z' };
const after = (runs: RunSummary[], fetchedAt = '2026-12-09T10:01:00Z') => ({ runs, fetchedAt });

describe('runEvents', () => {
  it('says nothing the first time, because everything on screen is old news', () => {
    expect(runEvents(undefined, after([make({ status: 'failed' })]), 'all')).toEqual([]);
  });

  it('reports a run that was going and has now failed', () => {
    const running = make({ status: 'running' });
    const events = runEvents({ runs: [running], fetchedAt: before.fetchedAt }, after([{ ...running, status: 'failed' }]), 'all');
    expect(events.map((e) => [e.kind, e.run.id])).toEqual([['failed', running.id]]);
  });

  it('reports a run that is new since the last look and already finished', () => {
    const fresh = make({ status: 'failed', createdAt: '2026-12-09T10:00:30Z' });
    expect(runEvents(before, after([fresh]), 'all').map((e) => e.kind)).toEqual(['failed']);
  });

  it('ignores a run that is new to the list but older than the last look', () => {
    const old = make({ status: 'failed', createdAt: '2026-12-09T09:00:00Z' });
    expect(runEvents(before, after([old]), 'all')).toEqual([]);
  });

  it('does not say the same thing twice', () => {
    const failed = make({ status: 'failed' });
    expect(runEvents({ runs: [failed], fetchedAt: before.fetchedAt }, after([failed]), 'all')).toEqual([]);
  });

  it('reports a run that now waits for a person, on any branch, even at the quiet level', () => {
    const queued = make({ status: 'running', branch: 'feat/x' });
    const events = runEvents({ runs: [queued], fetchedAt: before.fetchedAt }, after([{ ...queued, status: 'waiting' }]), 'important');
    expect(events.map((e) => e.kind)).toEqual(['waiting']);
  });

  it('at the quiet level keeps failures on the default branch and drops the rest', () => {
    const a = make({ status: 'running', branch: 'main' });
    const b = make({ status: 'running', branch: 'feat/x' });
    const c = make({ status: 'running', branch: 'main' });
    const events = runEvents(
      { runs: [a, b, c], fetchedAt: before.fetchedAt },
      after([{ ...a, status: 'failed' }, { ...b, status: 'failed' }, { ...c, status: 'success' }]),
      'important',
    );
    expect(events.map((e) => e.run.id)).toEqual([a.id]);
  });

  it('at the full level also reports failures on other branches and runs that passed', () => {
    const b = make({ status: 'running', branch: 'feat/x' });
    const c = make({ status: 'running' });
    const events = runEvents({ runs: [b, c], fetchedAt: before.fetchedAt }, after([{ ...b, status: 'failed' }, { ...c, status: 'success' }]), 'all');
    expect(events.map((e) => e.kind).sort()).toEqual(['failed', 'passed']);
  });

  it('says nothing at all when notifications are off', () => {
    const running = make({ status: 'running' });
    expect(runEvents({ runs: [running], fetchedAt: before.fetchedAt }, after([{ ...running, status: 'failed' }]), 'off')).toEqual([]);
  });

  it('counts a retry as a new result', () => {
    const failed = make({ status: 'failed', attempt: 1 });
    const retried = { ...failed, status: 'success' as const, attempt: 2 };
    expect(runEvents({ runs: [failed], fetchedAt: before.fetchedAt }, after([retried]), 'all').map((e) => e.kind)).toEqual(['passed']);
  });

  it('keeps accounts apart when two runs share an id', () => {
    const one = make({ id: '7', accountId: 'a1', status: 'running' });
    const two = make({ id: '7', accountId: 'a2', status: 'running' });
    const events = runEvents({ runs: [one, two], fetchedAt: before.fetchedAt }, after([{ ...one, status: 'failed' }, two]), 'all');
    expect(events.map((e) => e.run.accountId)).toEqual(['a1']);
  });
});

describe('flaky workflows are quieter', () => {
  const flakyHistory = (): RunSummary[] => [
    make({ workflow: 'Flaky', status: 'success', attempt: 2, createdAt: '2026-12-09T09:00:00Z' }),
    make({ workflow: 'Flaky', status: 'success', attempt: 2, createdAt: '2026-12-09T08:00:00Z' }),
    make({ workflow: 'Flaky', status: 'success', createdAt: '2026-12-09T07:00:00Z' }),
    make({ workflow: 'Flaky', status: 'success', createdAt: '2026-12-09T06:00:00Z' }),
  ];

  it('says nothing about one failure in a workflow that often fails and then passes on a retry, at the quiet level', () => {
    const running = make({ workflow: 'Flaky', status: 'running', createdAt: '2026-12-09T10:00:00Z' });
    const events = runEvents({ runs: [running, ...flakyHistory()], fetchedAt: before.fetchedAt }, after([{ ...running, status: 'failed' }, ...flakyHistory()]), 'important');
    expect(events).toEqual([]);
  });

  it('speaks up when it fails twice in a row', () => {
    const earlier = make({ workflow: 'Flaky', status: 'failed', createdAt: '2026-12-09T09:30:00Z' });
    const running = make({ workflow: 'Flaky', status: 'running', createdAt: '2026-12-09T10:00:00Z' });
    const history = [earlier, ...flakyHistory()];
    const events = runEvents({ runs: [running, ...history], fetchedAt: before.fetchedAt }, after([{ ...running, status: 'failed' }, ...history]), 'important');
    expect(events.map((e) => e.kind)).toEqual(['failed']);
  });

  it('still tells everything at the full level', () => {
    const running = make({ workflow: 'Flaky', status: 'running', createdAt: '2026-12-09T10:00:00Z' });
    const events = runEvents({ runs: [running, ...flakyHistory()], fetchedAt: before.fetchedAt }, after([{ ...running, status: 'failed' }, ...flakyHistory()]), 'all');
    expect(events.map((e) => e.kind)).toEqual(['failed']);
  });

  it('puts where it failed in the notice', () => {
    const [notice] = noticesFor([{ kind: 'failed', run: make({ workflow: 'CI', branch: 'main', title: 'Bump', version: null, failure: { job: 'test', step: 'Run tests', url: null } }) }]);
    expect(notice.body).toBe('CI on main · Failed in test › Run tests · Bump');
  });
});

describe('noticesFor', () => {
  const event = (over: Partial<RunSummary> = {}, kind: 'failed' | 'waiting' | 'passed' = 'failed') => ({ kind, run: make(over) });

  it('writes one notice per event, with where to go', () => {
    const [notice] = noticesFor([event({ repoName: 'o/api', workflow: 'Deploy', branch: 'main', title: 'Bump deps', version: '1.2.3' })]);
    expect(notice.title).toBe('Failed: o/api');
    expect(notice.body).toBe('Deploy on main · Bump deps · 1.2.3');
    expect(notice.path).toMatch(/^\/run\?account=a1&repo=o%2Fr&run=\d+$/);
  });

  it('words waiting and passing differently', () => {
    expect(noticesFor([event({}, 'waiting')])[0].title).toMatch(/^Needs approval/);
    expect(noticesFor([event({}, 'passed')])[0].title).toMatch(/^Passed/);
  });

  it('folds a flood into one notice that opens the activity page', () => {
    const many = Array.from({ length: 6 }, () => event());
    const notices = noticesFor([...many, event({}, 'passed')]);
    expect(notices).toHaveLength(1);
    expect(notices[0].title).toBe('7 runs finished');
    expect(notices[0].body).toBe('6 failed, 1 passed');
    expect(notices[0].path).toBe('/activity');
  });

  it('is empty when there is nothing to say', () => expect(noticesFor([])).toEqual([]));
});

describe('badgeCount', () => {
  it('counts the workflows whose default branch is failing, and the runs waiting for someone', () => {
    const runs = [
      make({ workflow: 'CI', status: 'failed' }),
      make({ workflow: 'Lint', status: 'success' }),
      make({ workflow: 'Deploy', status: 'waiting' }),
      make({ workflow: 'Docs', status: 'failed', branch: 'feat/x' }),
    ];
    expect(badgeCount(runs)).toBe(2);
  });

  it('is zero when all is well', () => expect(badgeCount([make()])).toBe(0));
});
