// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountInfo, AppState, BranchInfo, RepoBranches, RepoInfo } from '../../shared/types';
import type { Api } from '../../web/src/api';
import { AppProvider, useApp } from '../../web/src/context';
import { Repositories } from '../../web/src/pages/Repositories';

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

const account = (id: string, login: string): AccountInfo => ({ id, provider: 'github', baseUrl: 'https://api.github.com', login, name: null, avatarUrl: null, addedAt: '2026-01-01T00:00:00Z', scopes: null });
const a1 = account('a1', 'octo');
const a2 = account('a2', 'cy');
const stateOf = (accounts: AccountInfo[]): AppState => ({ git: false, accounts, watched: 1, oauth: { github: { configured: true, source: 'saved' } } });

const repo = (id: string, over: Partial<RepoInfo> = {}): RepoInfo => ({ accountId: 'a1', id, fullName: id, description: null, private: false, archived: false, defaultBranch: 'main', pushedAt: new Date(Date.now() - 2 * 3_600_000).toISOString(), url: `https://github.com/${id}`, watched: true, ...over });
const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

const info = (name: string, over: Partial<BranchInfo> = {}): BranchInfo => ({ name, sha: `sha-${name}`, isDefault: false, protected: false, committedAt: ago(5), author: 'Ada', subject: `Work on ${name}`, version: null, ahead: null, behind: null, run: null, pull: null, ...over });
const main = (over: Partial<BranchInfo> = {}) => info('main', { isDefault: true, version: '1.4.0', run: { id: '9', workflow: 'ci', status: 'success', createdAt: ago(1), url: 'https://x.test/9' }, ...over });
const result = (repoId: string, branches: BranchInfo[], over: Partial<RepoBranches> = {}): RepoBranches => ({ accountId: 'a1', repoId, repoName: repoId, defaultBranch: 'main', branches, truncated: false, complete: false, ...over });

function Refresh() {
  const { refreshActivity } = useApp();
  return (
    <button type="button" onClick={() => void refreshActivity(true)}>
      Refresh now
    </button>
  );
}

function Where() {
  const { search } = useLocation();
  return <output aria-label="address">{search}</output>;
}

function open(over: Partial<Api> = {}, { path = '/', accounts = [a1], repos }: { path?: string; accounts?: AccountInfo[]; repos?: Record<string, RepoInfo[]> } = {}) {
  const byAccount = repos ?? { a1: [repo('o/one'), repo('o/two'), repo('o/three', { watched: false })] };
  const api = {
    state: vi.fn().mockResolvedValue(stateOf(accounts)),
    repos: vi.fn(async (id: string) => byAccount[id] ?? []),
    branches: vi.fn(async (_account: string, repoId: string, options?: { all?: boolean }) => (options?.all ? result(repoId, [main(), info('feat/login', { ahead: 3, behind: 1 })], { complete: true }) : result(repoId, [main()]))),
    activity: vi.fn().mockResolvedValue({ runs: [], problems: [], fetchedAt: new Date().toISOString(), watched: 0 }),
    ...over,
  } as unknown as Api;
  render(
    <MemoryRouter initialEntries={[path]}>
      <AppProvider api={api} poll={false}>
        <Repositories />
        <Refresh />
        <Where />
      </AppProvider>
    </MemoryRouter>,
  );
  return api;
}

const toggle = (name: string) => screen.findByRole('button', { name });
const branchTable = (name: string) => within(screen.getByRole('table', { name: `Branches of ${name}` }));

describe('the Repositories home page', () => {
  it('shows a row for each watched repository with its default branch, version and newest run, and none for a repository that is not watched', async () => {
    const api = open();
    expect(await toggle('o/one')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'o/two' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'o/three' })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByText('1.4.0')).toHaveLength(2));
    expect(screen.getAllByText('Passed')).toHaveLength(2);
    expect(api.branches).toHaveBeenCalledWith('a1', 'o/one');
    expect(api.branches).not.toHaveBeenCalledWith('a1', 'o/one', expect.anything());
  });

  it('looks again, asking for fresh answers, when Refresh is pressed, including for the repositories that are open', async () => {
    const api = open({}, { path: '/?open=a1%3Ao%2Fone' });
    await waitFor(() => expect(api.branches).toHaveBeenCalledWith('a1', 'o/one', { all: true }));
    await userEvent.click(screen.getByRole('button', { name: 'Refresh now' }));
    await waitFor(() => expect(api.repos).toHaveBeenCalledWith('a1', true));
    await waitFor(() => expect(api.branches).toHaveBeenCalledWith('a1', 'o/one', { refresh: true }));
    await waitFor(() => expect(api.branches).toHaveBeenCalledWith('a1', 'o/one', { all: true, refresh: true }));
  });

  it('says it is reading while the repositories load', async () => {
    open({ repos: vi.fn(() => new Promise(() => undefined)) } as unknown as Partial<Api>);
    expect(await screen.findByRole('status', { name: 'Loading repositories' })).toBeInTheDocument();
  });

  it('shows the error of one repository with a way to try again, and the others stay', async () => {
    const branches = vi.fn(async (_a: string, repoId: string) => {
      if (repoId === 'o/two' && branches.mock.calls.filter((c) => c[1] === 'o/two').length === 1) throw new Error('The provider took too long to answer.');
      return result(repoId, [main()]);
    });
    open({ branches } as unknown as Partial<Api>);
    expect(await screen.findByText('The provider took too long to answer.')).toBeInTheDocument();
    expect(await screen.findByText('1.4.0')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getAllByText('1.4.0')).toHaveLength(2));
  });

  it('opens a repository to list every branch, once, and closes it again', async () => {
    const api = open();
    const row = await toggle('o/one');
    expect(row).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(row);
    expect(row).toHaveAttribute('aria-expanded', 'true');
    const table = await waitFor(() => branchTable('o/one'));
    expect(await table.findByText('feat/login')).toBeInTheDocument();
    expect(api.branches).toHaveBeenCalledWith('a1', 'o/one', { all: true });
    expect(api.branches).toHaveBeenCalledTimes(3);
    await userEvent.click(row);
    expect(row).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('table', { name: 'Branches of o/one' })).not.toBeInTheDocument();
    await userEvent.click(row);
    await waitFor(() => expect(branchTable('o/one').getByText('feat/login')).toBeInTheDocument());
    expect(api.branches).toHaveBeenCalledTimes(3);
  });

  it('gives each branch its version, newest run, last commit, pull request and distance from the default branch', async () => {
    open({
      branches: vi.fn(async (_a: string, repoId: string, options?: { all?: boolean }) =>
        options?.all
          ? result(repoId, [main(), info('feat/login', { version: '1.5.0-SNAPSHOT', ahead: 3, behind: 1, run: { id: '12', workflow: 'ci', status: 'failed', createdAt: ago(1), url: 'https://x.test/12' }, pull: { number: 7, title: 'Add login', url: 'https://github.com/o/one/pull/7', draft: false, checks: 'failing', review: 'review-required' }, author: 'Bob', subject: 'Add the form' }), info('old', { committedAt: null, author: null, subject: null })], { complete: true })
          : result(repoId, [main()]),
      ),
    } as unknown as Partial<Api>);
    await userEvent.click(await toggle('o/one'));
    const table = await waitFor(() => branchTable('o/one'));
    const feat = within((await table.findByText('feat/login')).closest('tr') as HTMLElement);
    expect(feat.getByText('1.5.0-SNAPSHOT')).toBeInTheDocument();
    expect(feat.getByRole('link', { name: /Failed/ })).toHaveAttribute('href', '/run?account=a1&repo=o%2Fone&run=12');
    expect(feat.getByText('Add the form')).toBeInTheDocument();
    expect(feat.getByText(/Bob/)).toBeInTheDocument();
    expect(feat.getByRole('link', { name: /#7 Add login/ })).toHaveAttribute('href', 'https://github.com/o/one/pull/7');
    expect(feat.getByText('Failing')).toBeInTheDocument();
    expect(feat.getByText('Review needed')).toBeInTheDocument();
    expect(feat.getByLabelText('3 commits ahead, 1 behind the default branch')).toBeInTheDocument();
    const old = within((await table.findByText('old')).closest('tr') as HTMLElement);
    expect(old.getAllByText('–').length).toBeGreaterThanOrEqual(4);
    expect(within(table.getByText('main').closest('tr') as HTMLElement).getByText('Default')).toBeInTheDocument();
  });

  it('opens and closes every repository at once', async () => {
    const api = open();
    await toggle('o/one');
    await userEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    await waitFor(() => expect(screen.getAllByRole('table', { name: /^Branches of / })).toHaveLength(2));
    expect(api.branches).toHaveBeenCalledWith('a1', 'o/two', { all: true });
    await userEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
    expect(screen.queryAllByRole('table', { name: /^Branches of / })).toHaveLength(0);
  });

  it('says when only the newest branches are listed', async () => {
    open({ branches: vi.fn(async (_a: string, repoId: string, o?: { all?: boolean }) => result(repoId, [main()], { truncated: Boolean(o?.all), complete: Boolean(o?.all) })) } as unknown as Partial<Api>);
    await userEvent.click(await toggle('o/one'));
    expect(await screen.findByText('Showing the newest 100 branches.')).toBeInTheDocument();
  });

  it('keeps the open repositories in the address, and opens them again from it', async () => {
    open();
    await userEvent.click(await toggle('o/one'));
    expect(screen.getByLabelText('address')).toHaveTextContent('?open=a1%3Ao%2Fone');
    cleanup();
    const api = open({}, { path: '/?open=a1%3Ao%2Ftwo' });
    expect(await toggle('o/two')).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() => expect(api.branches).toHaveBeenCalledWith('a1', 'o/two', { all: true }));
    expect(screen.getByRole('button', { name: 'o/one' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('keeps two accounts that have a repository of the same name apart', async () => {
    // Both rows get the same push time, so the sort by push time cannot swap them.
    const pushedAt = '2026-12-01T10:00:00.000Z';
    open({}, { accounts: [a1, a2], repos: { a1: [repo('o/same', { pushedAt })], a2: [repo('o/same', { accountId: 'a2', pushedAt })] } });
    const rows = await screen.findAllByRole('button', { name: 'o/same' });
    expect(rows).toHaveLength(2);
    await userEvent.click(rows[1]);
    expect(rows[0]).toHaveAttribute('aria-expanded', 'false');
    expect(rows[1]).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByLabelText('address')).toHaveTextContent('?open=a2%3Ao%2Fsame');
  });

  it('searches by repository name, and by the name of a branch that has been loaded', async () => {
    open();
    await userEvent.click(await toggle('o/one'));
    await waitFor(() => branchTable('o/one'));
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search repositories and branches' }), 'two');
    expect(screen.queryByRole('button', { name: 'o/one' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'o/two' })).toBeInTheDocument();
    await userEvent.clear(screen.getByRole('searchbox', { name: 'Search repositories and branches' }));
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search repositories and branches' }), 'login');
    expect(screen.getByRole('button', { name: 'o/one' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'o/two' })).not.toBeInTheDocument();
    expect(branchTable('o/one').getByText('feat/login')).toBeInTheDocument();
    expect(branchTable('o/one').queryByText('main')).not.toBeInTheDocument();
    expect(screen.getByText('Branches are searched in the repositories that are open.')).toBeInTheDocument();
  });

  it('shows a branch name with slashes and symbols as it is, and asks for it unchanged', async () => {
    const odd = 'feat/a#b%c-é';
    open({ branches: vi.fn(async (_a: string, repoId: string, o?: { all?: boolean }) => result(repoId, o?.all ? [main(), info(odd)] : [main()], { complete: Boolean(o?.all) })) } as unknown as Partial<Api>);
    await userEvent.click(await toggle('o/one'));
    const table = await waitFor(() => branchTable('o/one'));
    expect(await table.findByText(odd)).toBeInTheDocument();
  });

  it('asks to watch a repository when none is watched, and to add an account when there is none', async () => {
    open({}, { repos: { a1: [repo('o/three', { watched: false })] } });
    expect(await screen.findByText('No repository is watched yet.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Choose repositories' })).toHaveAttribute('href', '/settings/repositories');
    cleanup();
    open({}, { accounts: [] });
    expect(await screen.findByRole('link', { name: 'Add an account' })).toHaveAttribute('href', '/settings/accounts');
  });
});
