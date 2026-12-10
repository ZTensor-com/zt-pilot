// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AccountInfo, AppState, RunDetail } from '../../shared/types';
import type { Api } from '../../web/src/api';
import { App } from '../../web/src/App';
import { AppProvider } from '../../web/src/context';
import { workflowPath } from '../../web/src/lib/links';
import { RunPage } from '../../web/src/pages/RunPage';

afterEach(cleanup);

const account: AccountInfo = { id: 'a1', provider: 'github', baseUrl: 'https://api.github.com', login: 'octo', name: null, avatarUrl: null, addedAt: '2026-01-01T00:00:00Z', scopes: null };
const state: AppState = { git: false, accounts: [account], watched: 0, oauth: { github: { configured: false, source: null } } };

const detail = { id: '1', accountId: 'a1', repoId: 'o/r', repoName: 'o/r', provider: 'github', workflow: 'ci', title: 'Change', branch: 'main', defaultBranch: 'main', sha: 'abc', version: null, event: 'push', actor: 'ada', status: 'success', createdAt: '2026-12-01T10:00:00Z', startedAt: '2026-12-01T10:00:00Z', durationMs: 1000, attempt: 1, url: 'https://x.test/1', jobs: [] } as RunDetail;

const api = (): Api =>
  ({
    state: vi.fn().mockResolvedValue(state),
    repos: vi.fn().mockResolvedValue([]),
    activity: vi.fn().mockResolvedValue({ runs: [], problems: [], fetchedAt: new Date().toISOString(), watched: 0 }),
    run: vi.fn().mockResolvedValue(detail),
    git: {},
  }) as unknown as Api;

const open = (path: string, page: JSX.Element = <App />) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <AppProvider api={api()} poll={false}>
        {page}
      </AppProvider>
    </MemoryRouter>,
  );

describe('where the pages live', () => {
  it('puts Repositories first in the header, then Activity and Pull requests, each at its own address', async () => {
    open('/activity');
    const nav = within(await screen.findByRole('navigation', { name: 'Sections' }));
    expect(nav.getAllByRole('link').map((a) => [a.textContent?.trim(), a.getAttribute('href')])).toEqual([
      ['Repositories', '/'],
      ['Activity', '/activity'],
      ['Pull requests', '/pulls'],
    ]);
  });

  it('shows Activity at /activity and marks its tab as the current one', async () => {
    open('/activity');
    expect(await screen.findByRole('heading', { name: 'Activity', level: 1 })).toBeInTheDocument();
    const nav = within(screen.getByRole('navigation', { name: 'Sections' }));
    expect(nav.getByRole('link', { name: 'Activity' })).toHaveAttribute('aria-current', 'page');
    expect(nav.getByRole('link', { name: 'Repositories' })).not.toHaveAttribute('aria-current');
  });

  it('keeps the filters of an Activity address, so a workflow link opens the runs of that workflow', async () => {
    expect(workflowPath({ accountId: 'a1', repoId: 'o/r', workflow: 'Release (Prod)' })).toBe('/activity?view=runs&account=a1&repo=o%2Fr&workflow=Release%20(Prod)');
  });

  it('takes the name of the brand link from the page it leads to, which is Repositories', async () => {
    open('/activity');
    const brand = await screen.findByRole('link', { name: 'ZT Pilot, repositories' });
    expect(brand).toHaveAttribute('href', '/');
  });

  it('sends the back link of a run to Activity', async () => {
    open('/run?account=a1&repo=o%2Fr&run=1', <RunPage />);
    const back = await screen.findByRole('link', { name: 'Activity' });
    expect(back).toHaveAttribute('href', '/activity');
  });

  it('still chooses what to watch under Settings, Repositories', async () => {
    open('/settings/repositories');
    expect(await screen.findByRole('heading', { name: 'Repositories', level: 2 })).toBeInTheDocument();
  });
});
