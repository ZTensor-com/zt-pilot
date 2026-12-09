import { describe, expect, it } from 'vitest';
import { firstFailure } from '../../shared/failure';
import type { JobInfo } from '../../shared/types';

const job = (name: string, status: JobInfo['status'], steps: { name: string; status: JobInfo['status'] }[] = [], url: string | null = null): JobInfo => ({
  id: name, name, stage: null, status, startedAt: null, completedAt: null, url,
  steps: steps.map((s) => ({ ...s, startedAt: null, durationMs: null })),
});

describe('firstFailure', () => {
  it('is the first job that failed and the first step in it that failed', () => {
    const jobs = [job('lint', 'success'), job('test', 'failed', [{ name: 'a', status: 'success' }, { name: 'b', status: 'failed' }, { name: 'c', status: 'failed' }], 'https://x.test/j'), job('deploy', 'failed')];
    expect(firstFailure(jobs)).toEqual({ job: 'test', step: 'b', url: 'https://x.test/j' });
  });
  it('has no step when none is marked failed', () => expect(firstFailure([job('build', 'failed', [{ name: 'a', status: 'success' }])])).toEqual({ job: 'build', step: null, url: null }));
  it('is null when no job failed, or there are no jobs', () => {
    expect(firstFailure([job('a', 'success'), job('b', 'cancelled')])).toBeNull();
    expect(firstFailure([])).toBeNull();
  });
});
