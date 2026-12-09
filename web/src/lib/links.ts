import type { RunSummary } from '../../../shared/types';

export const runPath = (run: Pick<RunSummary, 'accountId' | 'repoId' | 'id'>) =>
  `/run?account=${encodeURIComponent(run.accountId)}&repo=${encodeURIComponent(run.repoId)}&run=${encodeURIComponent(run.id)}`;

/** The runs table of Activity, narrowed to one workflow. */
export const workflowPath = (row: { accountId: string; repoId: string; workflow: string }) =>
  `/activity?view=runs&account=${encodeURIComponent(row.accountId)}&repo=${encodeURIComponent(row.repoId)}&workflow=${encodeURIComponent(row.workflow)}`;
