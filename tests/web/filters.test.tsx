// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Activity as ActivityData, AppState, RunSummary } from '../../shared/types';
import type { Api } from '../../web/src/api';
import { AppProvider } from '../../web/src/context';
import { VIEWS_KEY } from '../../web/src/lib/views';
import { Activity } from '../../web/src/pages/Activity';

const state: AppState = {
  git: false,
  accounts: [{ id: 'a1', provider: 'github', baseUrl: 'https://api.github.com', login: 'octo', name: null, avatarUrl: null, addedAt: '2026-01-01T00:00:00Z', scopes: null }],
  watched: 1,
  oauth: { github: { configured: false, source: null } },
};
const run = (id: string, over: Partial<RunSummary>): RunSummary => ({
  id, accountId: 'a1', repoId: 'o/r', repoName: 'o/r', provider: 'github', workflow: 'CI', title: `Change ${id}`, branch: 'main', defaultBranch: 'main',
  sha: `sha${id}0000000`, version: null, event: 'push', actor: 'ada', status: 'success', createdAt: `2026-12-08T1${id}:00:00Z`, startedAt: null, durationMs: 1000, attempt: 1, url: 'https://x.test', ...over,
});
const runs = [
  run('1', { branch: 'main', actor: 'ada', version: '1.0.0', status: 'failed' }),
  run('2', { branch: 'feat/x', actor: 'bob', version: '1.1.0-SNAPSHOT' }),
  run('3', { branch: 'main', actor: 'bob', version: null }),
];
const activity: ActivityData = { runs: [...runs].reverse(), problems: [], fetchedAt: '2026-12-08T12:00:00Z', watched: 1 };

function Where() {
  const { search } = useLocation();
  return <output aria-label="address">{search}</output>;
}

function open(path = '/?view=runs') {
  const api = { state: vi.fn().mockResolvedValue(state), activity: vi.fn().mockResolvedValue(activity) } as unknown as Api;
  render(
    <MemoryRouter initialEntries={[path]}>
      <AppProvider api={api} poll={false}>
        <Activity />
        <Where />
      </AppProvider>
    </MemoryRouter>,
  );
}
const titles = () => screen.queryAllByRole('link', { name: /^Change \d/ }).map((a) => a.textContent);

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

/** The names of a drop-down's choices, read by opening it and closing it again. */
async function choicesOf(name: string) {
  await userEvent.click(screen.getByRole('combobox', { name }));
  const names = within(screen.getByRole('listbox', { name })).getAllByRole('option').map((o) => o.textContent);
  await userEvent.keyboard('{Escape}');
  return names;
}

/** Opens a drop-down and clicks one of its choices. */
async function choose(name: string, option: string) {
  await userEvent.click(screen.getByRole('combobox', { name }));
  await userEvent.click(within(screen.getByRole('listbox', { name })).getByRole('option', { name: option }));
}

describe('filtering by branch, person and version', () => {
  it('offers the branches, people and versions that exist, and narrows the runs to the one chosen', async () => {
    open();
    await screen.findAllByRole('link', { name: /^Change \d/ });
    expect(titles()).toHaveLength(3);

    expect(await choicesOf('Branch')).toEqual(['All branches', 'main', 'feat/x']);
    await choose('Branch', 'main');
    expect(titles()).toEqual(['Change 3', 'Change 1']);

    await choose('Person', 'bob');
    expect(titles()).toEqual(['Change 3']);
    expect(screen.getByLabelText('address')).toHaveTextContent('branch=main');
    expect(screen.getByLabelText('address')).toHaveTextContent('person=bob');
  });

  it('filters by version, including the runs that have none', async () => {
    open();
    await screen.findAllByRole('link', { name: /^Change \d/ });
    expect(await choicesOf('Version')).toEqual(['All versions', '1.1.0-SNAPSHOT', '1.0.0', 'No version']);
    await choose('Version', '1.0.0');
    expect(titles()).toEqual(['Change 1']);
    await choose('Version', 'No version');
    expect(titles()).toEqual(['Change 3']);
  });

  it('starts from what is in the address, so a link can share a filter', async () => {
    open('/?view=runs&person=ada');
    await screen.findAllByRole('link', { name: /^Change \d/ });
    expect(titles()).toEqual(['Change 1']);
    expect(screen.getByRole('combobox', { name: 'Person' })).toHaveTextContent('ada');
  });

  it('clears them all with Clear filters', async () => {
    open('/?view=runs&branch=feat%2Fx&person=bob');
    await screen.findAllByRole('link', { name: /^Change \d/ });
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(titles()).toHaveLength(3);
  });
});

describe('saved views', () => {
  it('saves the filters under a name, and brings them back later', async () => {
    open('/?view=runs&branch=main&status=failed');
    await screen.findAllByRole('link', { name: /^Change \d/ });
    await userEvent.click(screen.getByRole('button', { name: 'Save view' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'View name' }), 'Failing on main');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(JSON.parse(window.localStorage.getItem(VIEWS_KEY)!)).toEqual([{ name: 'Failing on main', query: 'branch=main&status=failed&view=runs' }]);

    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(titles()).toHaveLength(3);
    await choose('Saved views', 'Failing on main');
    expect(titles()).toEqual(['Change 1']);
    expect(screen.getByRole('combobox', { name: 'Saved views' })).toHaveTextContent('Failing on main');
  });

  it('saves with Enter, and then offers to delete it instead of saving it again', async () => {
    open('/?view=runs&branch=main');
    await screen.findAllByRole('link', { name: /^Change \d/ });
    await userEvent.click(screen.getByRole('button', { name: 'Save view' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'View name' }), 'Main{Enter}');
    expect(JSON.parse(window.localStorage.getItem(VIEWS_KEY)!)).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Save view' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete view' })).toBeInTheDocument();
  });

  it('cancels with Escape, and saves nothing', async () => {
    open('/?view=runs&branch=main');
    await screen.findAllByRole('link', { name: /^Change \d/ });
    await userEvent.click(screen.getByRole('button', { name: 'Save view' }));
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('textbox', { name: 'View name' })).not.toBeInTheDocument();
    expect(window.localStorage.getItem(VIEWS_KEY)).toBeNull();
  });

  it('has nothing to save when no filter is set', async () => {
    open('/');
    await screen.findByRole('heading', { name: 'Activity' });
    expect(screen.queryByRole('button', { name: 'Save view' })).not.toBeInTheDocument();
  });

  it('deletes the view that is on screen', async () => {
    window.localStorage.setItem(VIEWS_KEY, JSON.stringify([{ name: 'Mine', query: 'branch=main' }]));
    open('/?branch=main');
    await screen.findByRole('heading', { name: 'Activity' });
    await userEvent.click(screen.getByRole('button', { name: 'Delete view' }));
    expect(JSON.parse(window.localStorage.getItem(VIEWS_KEY)!)).toEqual([]);
    expect(screen.queryByRole('combobox', { name: 'Saved views' })).not.toBeInTheDocument();
  });

  it('does not offer to delete when the filters on screen are not a saved view', async () => {
    window.localStorage.setItem(VIEWS_KEY, JSON.stringify([{ name: 'Mine', query: 'branch=main' }]));
    open('/?branch=feat%2Fx');
    await screen.findByRole('heading', { name: 'Activity' });
    expect(screen.queryByRole('button', { name: 'Delete view' })).not.toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Saved views' })).toHaveValue('');
  });

  it('says so when there is no room for another view', async () => {
    window.localStorage.setItem(VIEWS_KEY, JSON.stringify(Array.from({ length: 30 }, (_, i) => ({ name: `v${i}`, query: `q=${i}` }))));
    open('/?branch=main');
    await screen.findByRole('heading', { name: 'Activity' });
    await userEvent.click(screen.getByRole('button', { name: 'Save view' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'View name' }), 'Extra{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent(/30 views/i);
  });
});

describe('the Repositories view', () => {
  it('compares repositories: the version each one is on, and how its latest run went', async () => {
    open('/?view=repos');
    const table = await screen.findByRole('table', { name: /repositories/i });
    const headers = within(table).getAllByRole('columnheader').map((h) => h.textContent?.trim());
    expect(headers).toEqual(['Repository', 'Version', 'Latest run', 'Workflows']);
    const [row] = within(table).getAllByRole('row').slice(1);
    expect(within(row).getByText('o/r')).toBeInTheDocument();
    expect(within(row).getByText('1.0.0')).toBeInTheDocument();
    expect(within(row).getByText('1 workflow')).toBeInTheDocument();
  });

  it('is one of the three views, and the choice is in the address', async () => {
    open('/');
    await screen.findByRole('heading', { name: 'Activity' });
    await userEvent.click(screen.getByRole('button', { name: 'Repositories' }));
    expect(screen.getByLabelText('address')).toHaveTextContent('view=repos');
    expect(screen.getByRole('button', { name: 'Repositories' })).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('looking at one workflow', () => {
  const drilled = '/?view=runs&account=a1&repo=o%2Fr&workflow=CI';

  it('says which workflow the runs are for, and offers a way back to all of them', async () => {
    open(drilled);
    await screen.findAllByRole('link', { name: /^Change \d/ });
    expect(screen.getByText(/Only the workflow/)).toHaveTextContent('CI');
    await userEvent.click(screen.getByRole('button', { name: 'Show all workflows' }));
    expect(screen.queryByText(/Only the workflow/)).not.toBeInTheDocument();
    expect(screen.getByLabelText('address')).toHaveTextContent(/^$/);
    expect(screen.getByRole('button', { name: 'Workflows' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('shows every workflow again when you go back to the Workflows tab, not just the one you looked into', async () => {
    open(drilled);
    await screen.findAllByRole('link', { name: /^Change \d/ });
    await userEvent.click(screen.getByRole('button', { name: 'Workflows' }));
    expect(screen.queryByText(/Only the workflow/)).not.toBeInTheDocument();
    expect(screen.getByLabelText('address')).toHaveTextContent(/^$/);
  });

  it('keeps the filters you chose yourself when you leave a workflow', async () => {
    open(`${drilled}&branch=main&person=bob`);
    await screen.findAllByRole('link', { name: /^Change \d/ });
    await userEvent.click(screen.getByRole('button', { name: 'Workflows' }));
    expect(screen.getByLabelText('address')).toHaveTextContent('branch=main');
    expect(screen.getByLabelText('address')).toHaveTextContent('person=bob');
    expect(screen.getByLabelText('address')).not.toHaveTextContent('workflow=');
    expect(screen.getByLabelText('address')).not.toHaveTextContent('repo=');
  });

  it('leaves a repository you chose yourself alone when no workflow is picked', async () => {
    open('/?view=runs&account=a1&repo=o%2Fr');
    await screen.findAllByRole('link', { name: /^Change \d/ });
    await userEvent.click(screen.getByRole('button', { name: 'Workflows' }));
    expect(screen.getByLabelText('address')).toHaveTextContent('repo=o%2Fr');
    expect(screen.getByLabelText('address')).not.toHaveTextContent('view=');
  });
});
