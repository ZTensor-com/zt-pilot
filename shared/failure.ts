import type { Failure, JobInfo } from './types';

/** Where a run went wrong: the first job that failed, the first step in it that failed, and where to read its log. Null when no job failed. */
export function firstFailure(jobs: JobInfo[]): Failure | null {
  const job = jobs.find((j) => j.status === 'failed');
  return job ? { job: job.name, step: job.steps.find((s) => s.status === 'failed')?.name ?? null, url: job.url } : null;
}
