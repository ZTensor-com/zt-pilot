// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RunDetail, RunSummary } from '../../shared/types';
import type { Api } from '../../web/src/api';
import { RunTable } from '../../web/src/components/RunTable';
import { WorkflowTable } from '../../web/src/components/WorkflowTable';
import { AppProvider } from '../../web/src/context';
import { groupWorkflows } from '../../web/src/lib/derive';
import { RunPage } from '../../web/src/pages/RunPage';

afterEach(cleanup);

const NOW = Date.parse('2026-12-08T12:00:00Z');
const run = (over: Partial<RunSummary> = {}): RunSummary => ({
  id: '1',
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
  createdAt: '2026-12-08T11:00:00Z',
  startedAt: '2026-12-08T11:00:00Z',
  durationMs: 60_000,
  attempt: 1,
  url: 'https://x.test/1',
  ...over,
});

describe('the version of the repository, in the runs table', () => {
  it('has a Version column with the version each run was for, and a dash where there is none', () => {
    render(
      <MemoryRouter>
        <RunTable runs={[run({ id: '2', version: '2.0.0-SNAPSHOT' }), run({ id: '1', version: null })]} now={NOW} />
      </MemoryRouter>,
    );
    const headers = screen.getAllByRole('columnheader').map((h) => h.textContent?.trim());
    expect(headers).toContain('Version');
    const column = headers.indexOf('Version');
    const rows = screen.getAllByRole('row').slice(1);
    const cell = (row: HTMLElement) => (row.querySelectorAll('th, td')[column] as HTMLElement).querySelector('.measured, .faint')?.textContent?.trim();
    expect(cell(rows[0])).toBe('2.0.0-SNAPSHOT');
    expect(cell(rows[1])).toBe('–');
  });
});

describe('the version of the repository, in the workflow ledger', () => {
  const cells = (runs: RunSummary[]) => {
    render(
      <MemoryRouter>
        <WorkflowTable rows={groupWorkflows(runs)} accounts={new Map()} now={NOW} />
      </MemoryRouter>,
    );
    const headers = screen.getAllByRole('columnheader').map((h) => h.textContent?.trim());
    const column = headers.indexOf('Version');
    const rows = screen.getAllByRole('row').slice(1);
    return { headers, column, text: (row: number) => (rows[row].querySelectorAll('th, td')[column] as HTMLElement | undefined)?.textContent?.trim() };
  };

  it('has a Version column, between the latest run and the usual time, with the version the latest run was for', () => {
    const { headers, text } = cells([run({ id: '2', version: '3.4.5', createdAt: '2026-12-08T11:00:00Z' }), run({ id: '1', version: '3.4.4', createdAt: '2026-12-08T10:00:00Z' })]);
    expect(headers).toEqual(['Workflow', 'Last runs, oldest to newest', 'Latest run', 'Version', 'Usual time']);
    expect(text(0)).toBe('3.4.5');
  });

  it('shows a dash for a workflow whose latest run has no version', () => {
    const { text } = cells([run({ version: null })]);
    expect(text(0)).toBe('–');
  });

  it('shows the version only in its column, not a second time under the branch', () => {
    cells([run({ version: '3.4.5' })]);
    expect(screen.getAllByText('3.4.5')).toHaveLength(1);
  });
});

describe('the version of the repository, on the run page', () => {
  const open = (detail: Partial<RunDetail>) => {
    const api = { run: vi.fn().mockResolvedValue({ ...run(), jobs: [], ...detail }) } as unknown as Api;
    render(
      <MemoryRouter initialEntries={['/run?account=a1&repo=o%2Fr&run=1']}>
        <AppProvider api={api} poll={false}>
          <RunPage />
        </AppProvider>
      </MemoryRouter>,
    );
  };

  it('lists the version with the branch and commit', async () => {
    open({ version: '1.7.0' });
    const fact = (await screen.findByText('Version')).closest('.fact') as HTMLElement;
    expect(within(fact).getByText('1.7.0')).toBeInTheDocument();
  });

  it('says none was found rather than leaving a blank', async () => {
    open({ version: null });
    const fact = (await screen.findByText('Version')).closest('.fact') as HTMLElement;
    expect(within(fact).getByText(/no version found/i)).toBeInTheDocument();
  });
});

describe('a version that changed between runs', () => {
  it('is marked in the runs table with the version it replaced, and only on the run where it changed', () => {
    render(
      <MemoryRouter>
        <RunTable
          runs={[
            run({ id: '3', version: '1.2.4', createdAt: '2026-12-08T11:30:00Z' }),
            run({ id: '2', version: '1.2.3', createdAt: '2026-12-08T11:00:00Z' }),
            run({ id: '1', version: '1.2.3', createdAt: '2026-12-08T10:00:00Z' }),
          ]}
          now={NOW}
        />
      </MemoryRouter>,
    );
    const marks = screen.getAllByRole('img', { name: /changed from/i });
    expect(marks).toHaveLength(1);
    expect(marks[0]).toHaveAccessibleName('Changed from 1.2.3');
    expect(screen.getAllByRole('row')[1]).toContainElement(marks[0]);
  });

  it('is marked in the workflow ledger on the latest run', () => {
    render(
      <MemoryRouter>
        <WorkflowTable rows={groupWorkflows([run({ id: '2', version: '3.4.5', createdAt: '2026-12-08T11:00:00Z' }), run({ id: '1', version: '3.4.4', createdAt: '2026-12-08T10:00:00Z' })])} accounts={new Map()} now={NOW} />
      </MemoryRouter>,
    );
    expect(screen.getByRole('img', { name: 'Changed from 3.4.4' })).toBeInTheDocument();
  });

  it('is not marked when the version did not change', () => {
    render(
      <MemoryRouter>
        <WorkflowTable rows={groupWorkflows([run({ id: '2', version: '3.4.5', createdAt: '2026-12-08T11:00:00Z' }), run({ id: '1', version: '3.4.5', createdAt: '2026-12-08T10:00:00Z' })])} accounts={new Map()} now={NOW} />
      </MemoryRouter>,
    );
    expect(screen.queryByRole('img', { name: /changed from/i })).not.toBeInTheDocument();
  });
});

describe('a SNAPSHOT on the default branch', () => {
  it('is labelled in both tables, quietly, and a release or a feature branch is not', () => {
    render(
      <MemoryRouter>
        <RunTable runs={[run({ id: '3', version: '2.0.0-SNAPSHOT' }), run({ id: '2', version: '1.0.0' }), run({ id: '1', version: '2.0.0-SNAPSHOT', branch: 'feat/x' })]} now={NOW} />
      </MemoryRouter>,
    );
    expect(screen.getAllByText('snapshot')).toHaveLength(1);
    cleanup();
    render(
      <MemoryRouter>
        <WorkflowTable rows={groupWorkflows([run({ version: '2.0.0-SNAPSHOT' })])} accounts={new Map()} now={NOW} />
      </MemoryRouter>,
    );
    expect(screen.getByText('snapshot')).toHaveAttribute('title', expect.stringMatching(/not a release/i));
  });
});

describe('where a run failed', () => {
  const failed = (failure?: RunSummary['failure']) => run({ status: 'failed', failure });

  it('is said in the workflow ledger under the latest run, with a link to read the log', () => {
    render(
      <MemoryRouter>
        <WorkflowTable rows={groupWorkflows([failed({ job: 'test', step: 'Run tests', url: 'https://x.test/job/9' })])} accounts={new Map()} now={NOW} />
      </MemoryRouter>,
    );
    expect(screen.getByText('test › Run tests')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open the log' })).toHaveAttribute('href', 'https://x.test/job/9');
  });

  it('names the job alone when no step is known, and has no link when there is no log address', () => {
    render(
      <MemoryRouter>
        <WorkflowTable rows={groupWorkflows([failed({ job: 'build', step: null, url: null })])} accounts={new Map()} now={NOW} />
      </MemoryRouter>,
    );
    expect(screen.getByText('build')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Open the log' })).not.toBeInTheDocument();
  });

  it('says nothing for a run that did not fail, or when it is not known where', () => {
    render(
      <MemoryRouter>
        <WorkflowTable rows={groupWorkflows([run({ workflow: 'a' }), failed(undefined)].map((r, i) => ({ ...r, workflow: `w${i}` })))} accounts={new Map()} now={NOW} />
      </MemoryRouter>,
    );
    expect(screen.queryByText(/Failed in/)).not.toBeInTheDocument();
  });

  it('shows a flaky workflow with how often it needed a retry', () => {
    const runs = [
      run({ id: '4', attempt: 2, createdAt: '2026-12-08T11:30:00Z' }),
      run({ id: '3', attempt: 2, createdAt: '2026-12-08T11:00:00Z' }),
      run({ id: '2', createdAt: '2026-12-08T10:30:00Z' }),
      run({ id: '1', createdAt: '2026-12-08T10:00:00Z' }),
    ];
    render(
      <MemoryRouter>
        <WorkflowTable rows={groupWorkflows(runs)} accounts={new Map()} now={NOW} />
      </MemoryRouter>,
    );
    expect(screen.getByText('Flaky: 2 of 4 needed a retry')).toBeInTheDocument();
    expect(screen.queryByText('Passed on a retry')).not.toBeInTheDocument();
  });

  it('keeps the quieter note for a single retry', () => {
    render(
      <MemoryRouter>
        <WorkflowTable rows={groupWorkflows([run({ id: '2', attempt: 2, createdAt: '2026-12-08T11:00:00Z' }), run({ id: '1', createdAt: '2026-12-08T10:00:00Z' })])} accounts={new Map()} now={NOW} />
      </MemoryRouter>,
    );
    expect(screen.getByText('Passed on a retry')).toBeInTheDocument();
  });

  it('is on the run page, from the jobs, above the job list', async () => {
    const api = {
      run: vi.fn().mockResolvedValue({
        ...run({ status: 'failed' }),
        jobs: [
          { id: 'j1', name: 'lint', stage: null, status: 'success', startedAt: null, completedAt: null, steps: [], url: null },
          { id: 'j2', name: 'test', stage: null, status: 'failed', startedAt: null, completedAt: null, steps: [{ name: 'Run tests', status: 'failed', startedAt: null, durationMs: null }], url: 'https://x.test/job/2' },
        ],
      }),
    } as unknown as Api;
    render(
      <MemoryRouter initialEntries={['/run?account=a1&repo=o%2Fr&run=1']}>
        <AppProvider api={api} poll={false}>
          <RunPage />
        </AppProvider>
      </MemoryRouter>,
    );
    const why = await screen.findByRole('region', { name: 'Why it failed' });
    expect(within(why).getByText(/test/)).toBeInTheDocument();
    expect(within(why).getByText(/Run tests/)).toBeInTheDocument();
    expect(within(why).getByRole('link', { name: 'Open the log' })).toHaveAttribute('href', 'https://x.test/job/2');
  });

  it('is not on the run page for a run that passed', async () => {
    const api = { run: vi.fn().mockResolvedValue({ ...run(), jobs: [] }) } as unknown as Api;
    render(
      <MemoryRouter initialEntries={['/run?account=a1&repo=o%2Fr&run=1']}>
        <AppProvider api={api} poll={false}>
          <RunPage />
        </AppProvider>
      </MemoryRouter>,
    );
    await screen.findByText('Version');
    expect(screen.queryByRole('region', { name: 'Why it failed' })).not.toBeInTheDocument();
  });
});
