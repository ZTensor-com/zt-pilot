// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountInfo, Activity as ActivityData, AppState, PullRequest, RunSummary } from '../../shared/types';
import type { Api } from '../../web/src/api';
import { App } from '../../web/src/App';
import { AppProvider } from '../../web/src/context';
import { SCOPE_KEY } from '../../web/src/lib/scope';

const octo: AccountInfo = { id: 'a1', provider: 'github', baseUrl: 'https://api.github.com', login: 'octo', name: null, avatarUrl: 'https://avatars.test/octo.png', addedAt: '2026-01-01T00:00:00Z', scopes: null };
const cy: AccountInfo = { id: 'a2', provider: 'gitlab', baseUrl: 'https://gitlab.com', login: 'cy', name: null, avatarUrl: null, addedAt: '2026-01-02T00:00:00Z', scopes: null };
const stateOf = (accounts: AccountInfo[]): AppState => ({ git: false, accounts, watched: 2, oauth: { github: { configured: false, source: null } } });

const run = (id: string, accountId: string): RunSummary => ({
  id, accountId, repoId: `r${accountId}`, repoName: `repo-${accountId}`, provider: 'github', workflow: 'CI', title: `Change ${id}`, branch: 'main', defaultBranch: 'main',
  sha: `sha${id}0000000`, version: null, event: 'push', actor: 'ada', status: 'success', createdAt: `2026-12-08T1${id}:00:00Z`, startedAt: null, durationMs: 1000, attempt: 1, url: 'https://x.test', ...({} as object),
});
const activity: ActivityData = { runs: [run('3', 'a2'), run('2', 'a1'), run('1', 'a1')], problems: [], fetchedAt: '2026-12-08T12:00:00Z', watched: 2 };
const pull = (id: string, accountId: string): PullRequest => ({
  id, number: Number(id), accountId, repoId: `r${accountId}`, repoName: `repo-${accountId}`, provider: 'github', title: `Pull ${id}`, branch: 'x', base: 'main', author: 'ada', draft: false,
  checks: 'none', review: 'none', url: 'https://x.test/p', createdAt: '2026-12-08T10:00:00Z', updatedAt: '2026-12-08T11:00:00Z',
});

function open(path = '/activity?view=runs', accounts = [octo, cy], over: Partial<Api> = {}) {
  const api = {
    state: vi.fn().mockResolvedValue(stateOf(accounts)),
    activity: vi.fn().mockResolvedValue(activity),
    pulls: vi.fn().mockResolvedValue({ pulls: [pull('1', 'a1'), pull('2', 'a2')], problems: [], fetchedAt: '2026-12-08T12:00:00Z', watched: 2 }),
    removeAccount: vi.fn().mockResolvedValue(undefined),
    repos: vi.fn().mockResolvedValue([]),
    ...over,
  } as unknown as Api;
  render(
    <MemoryRouter initialEntries={[path]}>
      <AppProvider api={api} poll={false}>
        <App />
      </AppProvider>
    </MemoryRouter>,
  );
  return api;
}
const titles = () => screen.queryAllByRole('link', { name: /^Change \d/ }).map((a) => a.textContent);
const menuButton = () => screen.findByRole('button', { name: 'Account menu' });

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  cleanup();
  delete (window as { ztPilot?: unknown }).ztPilot;
});

describe('the account menu', () => {
  it('replaces the settings button, and shows the picture of the account you are looking at', async () => {
    open('/activity?view=runs', [octo]);
    const button = await menuButton();
    expect(screen.queryByRole('link', { name: 'Settings' })).not.toBeInTheDocument();
    expect(within(button).getByRole('presentation', { hidden: true })).toHaveAttribute('src', 'https://avatars.test/octo.png');
  });

  it('draws a pattern of its own from the name when the account has no picture, the same one every time', async () => {
    open('/activity?view=runs', [cy]);
    const first = (await menuButton()).querySelector('svg.avatar')?.innerHTML;
    expect(first).toBeTruthy();
    expect((await menuButton()).querySelector('img')).toBeNull();
    cleanup();
    open('/activity?view=runs', [cy]);
    expect((await menuButton()).querySelector('svg.avatar')?.innerHTML).toBe(first);
  });

  it('draws the pattern instead when the picture cannot be loaded', async () => {
    open('/activity?view=runs', [octo]);
    const button = await menuButton();
    const img = button.querySelector('img')!;
    expect(img).toBeTruthy();
    fireEvent.error(img);
    await vi.waitFor(() => expect(button.querySelector('img')).toBeNull());
    expect(button.querySelector('svg.avatar')).toBeTruthy();
  });

  it('lists every account to look at, with all of them chosen to begin with, then Add an account and Settings', async () => {
    open();
    await userEvent.click(await menuButton());
    const menu = screen.getByRole('menu', { name: 'Account' });
    const choices = within(menu).getAllByRole('menuitemradio');
    expect(choices.map((c) => c.textContent)).toEqual(['All accounts', 'octoGitHub', 'cyGitLab']);
    expect(choices[0]).toHaveAttribute('aria-checked', 'true');
    expect(within(menu).getByRole('menuitem', { name: 'Add an account' })).toHaveAttribute('href', '/settings/accounts');
    expect(within(menu).getByRole('menuitem', { name: 'Settings' })).toHaveAttribute('href', '/settings');
  });

  it('shows only one account’s runs when it is chosen, remembers it, and takes the account filter away', async () => {
    open();
    await screen.findAllByRole('link', { name: /^Change \d/ });
    expect(titles()).toHaveLength(3);
    expect(screen.queryByRole('combobox', { name: 'Account' })).not.toBeInTheDocument();
    await userEvent.click(await menuButton());
    await userEvent.click(screen.getByRole('menuitemradio', { name: /cy/ }));
    expect(titles()).toEqual(['Change 3']);
    expect(window.localStorage.getItem(SCOPE_KEY)).toBe('a2');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    await userEvent.click(await menuButton());
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'All accounts' }));
    expect(titles()).toHaveLength(3);
    expect(window.localStorage.getItem(SCOPE_KEY)).toBeNull();
  });

  it('starts on the account it was left on, and forgets one that is no longer signed in', async () => {
    window.localStorage.setItem(SCOPE_KEY, 'a1');
    open();
    await screen.findAllByRole('link', { name: /^Change \d/ });
    expect(titles()).toEqual(['Change 2', 'Change 1']);
    cleanup();
    window.localStorage.setItem(SCOPE_KEY, 'gone');
    open();
    await screen.findAllByRole('link', { name: /^Change \d/ });
    expect(titles()).toHaveLength(3);
  });

  it('applies to the pull requests too', async () => {
    window.localStorage.setItem(SCOPE_KEY, 'a2');
    open('/pulls');
    expect(await screen.findByText('Pull 2')).toBeInTheDocument();
    expect(screen.queryByText('Pull 1')).not.toBeInTheDocument();
  });

  it('does not hide a workflow you opened from another account', async () => {
    window.localStorage.setItem(SCOPE_KEY, 'a2');
    open('/activity?view=runs&account=a1&repo=ra1&workflow=CI');
    await screen.findAllByRole('link', { name: /^Change \d/ });
    expect(titles()).toEqual(['Change 2', 'Change 1']);
  });

  it('signs out of the account you are looking at, after asking, and goes back to all of them', async () => {
    window.localStorage.setItem(SCOPE_KEY, 'a2');
    const api = open();
    await userEvent.click(await menuButton());
    await userEvent.click(screen.getByRole('menuitem', { name: 'Sign out of cy' }));
    expect(api.removeAccount).not.toHaveBeenCalled();
    expect(screen.getByText('Forget this token?')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Keep' }));
    expect(api.removeAccount).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Sign out of cy' }));
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(api.removeAccount).toHaveBeenCalledWith('a2');
    await vi.waitFor(() => expect(window.localStorage.getItem(SCOPE_KEY)).toBeNull());
  });

  it('offers to sign out the only account there is, and nothing to sign out when looking at all of several', async () => {
    open('/activity?view=runs', [octo]);
    await userEvent.click(await menuButton());
    expect(screen.getByRole('menuitem', { name: 'Sign out of octo' })).toBeInTheDocument();
    cleanup();
    open();
    await userEvent.click(await menuButton());
    expect(screen.queryByRole('menuitem', { name: /Sign out/ })).not.toBeInTheDocument();
  });

  it('shows the error when signing out fails, and keeps the account', async () => {
    window.localStorage.setItem(SCOPE_KEY, 'a2');
    open('/activity?view=runs', [octo, cy], { removeAccount: vi.fn().mockRejectedValue(new Error('The disk is full.')) });
    await userEvent.click(await menuButton());
    await userEvent.click(screen.getByRole('menuitem', { name: 'Sign out of cy' }));
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByText('The disk is full.')).toBeInTheDocument();
    expect(window.localStorage.getItem(SCOPE_KEY)).toBe('a2');
  });

  it('offers Quit only in the desktop app, and asks the app to quit', async () => {
    open();
    await userEvent.click(await menuButton());
    expect(screen.queryByRole('menuitem', { name: 'Quit ZT Pilot' })).not.toBeInTheDocument();
    cleanup();
    const quit = vi.fn().mockResolvedValue(undefined);
    (window as { ztPilot?: unknown }).ztPilot = { token: 't', quit };
    open();
    await userEvent.click(await menuButton());
    await userEvent.click(screen.getByRole('menuitem', { name: 'Quit ZT Pilot' }));
    expect(quit).toHaveBeenCalledTimes(1);
  });

  it('closes with Escape and gives focus back to its button, and with a click elsewhere', async () => {
    open();
    const button = await menuButton();
    await userEvent.click(button);
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(button).toHaveFocus();
    await userEvent.click(button);
    await userEvent.click(screen.getByRole('heading', { name: 'Activity', level: 1 }));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('opens from the keyboard and moves with the arrow keys', async () => {
    open();
    const button = await menuButton();
    button.focus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByRole('menuitemradio', { name: 'All accounts' })).toHaveFocus();
    await userEvent.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitemradio', { name: /octo/ })).toHaveFocus();
    await userEvent.keyboard('{ArrowUp}{ArrowUp}');
    expect(screen.getByRole('menuitem', { name: 'Settings' })).toHaveFocus();
  });
});
