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
    const cell = (row: HTMLElement) => (row.querySelectorAll('th, td')[column] as HTMLElement).textContent?.trim();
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
