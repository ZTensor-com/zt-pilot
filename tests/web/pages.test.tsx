// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AccountInfo, AppState, RepoInfo } from '../../shared/types';
import type { Api } from '../../web/src/api';
import { AppProvider } from '../../web/src/context';
import { Accounts } from '../../web/src/pages/Accounts';
import { WatchRepositories } from '../../web/src/pages/WatchRepositories';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const configured: AppState = { git: false, accounts: [], watched: 0, oauth: { github: { configured: true, source: 'saved' } } };

const account: AccountInfo = {
  id: 'a1',
  provider: 'github',
  baseUrl: 'https://api.github.com',
  login: 'octo',
  name: null,
  avatarUrl: null,
  addedAt: '2026-01-01T00:00:00Z',
  scopes: null,
};

const repo = (id: string, watched = false): RepoInfo => ({
  accountId: 'a1',
  id,
  fullName: id,
  description: null,
  private: false,
  archived: false,
  defaultBranch: 'main',
  pushedAt: '2026-01-01T00:00:00Z',
  url: `https://example.invalid/${id}`,
  watched,
});

function fakeApi(over: Partial<Api> = {}, state: AppState = { git: false, accounts: [account], watched: 0, oauth: { github: { configured: false, source: null } } }): Api {
  return {
    state: vi.fn().mockResolvedValue(state),
    addAccount: vi.fn(),
    removeAccount: vi.fn(),
    repos: vi.fn().mockResolvedValue([repo('octo/one'), repo('octo/two')]),
    setWatched: vi.fn().mockResolvedValue(undefined),
    activity: vi.fn().mockResolvedValue({ runs: [], problems: [], fetchedAt: new Date().toISOString(), watched: [] }),
    run: vi.fn(),
    startSignIn: vi.fn(),
    checkSignIn: vi.fn(),
    saveGithubClientId: vi.fn().mockResolvedValue(undefined),
    ...over,
  } as Api;
}

const mount = (api: Api, page: JSX.Element) =>
  render(
    <MemoryRouter>
      <AppProvider api={api} poll={false}>
        {page}
      </AppProvider>
    </MemoryRouter>,
  );

describe('Accounts', () => {
  it('shows the reason a token was refused', async () => {
    const api = fakeApi({ addAccount: vi.fn().mockRejectedValue(new Error('GitHub did not accept that token.')) });
    mount(api, <Accounts />);
    await userEvent.type(await screen.findByLabelText('Access token'), 'ghp_bad');
    await userEvent.click(screen.getByRole('button', { name: /check and add/i }));
    expect(await screen.findByText('GitHub did not accept that token.')).toBeInTheDocument();
    expect(api.addAccount).toHaveBeenCalledWith({ provider: 'github', token: 'ghp_bad' });
  });

  it('sends the self-hosted address only when one is typed, and reloads the accounts after a success', async () => {
    const addAccount = vi.fn().mockResolvedValue({ ...account, id: 'a2', login: 'second' });
    const api = fakeApi({ addAccount });
    mount(api, <Accounts />);
    await userEvent.click(await screen.findByRole('button', { name: 'GitLab' }));
    await userEvent.type(screen.getByLabelText('Access token'), 'glpat-ok');
    await userEvent.click(screen.getByRole('button', { name: /check and add/i }));
    await waitFor(() => expect(addAccount).toHaveBeenCalledWith({ provider: 'gitlab', token: 'glpat-ok' }));
    await waitFor(() => expect((api.state as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(1));
    expect(screen.getByLabelText('Access token')).toHaveValue('');
  });
});

describe('Watching repositories', () => {
  it('ticks a repository at once and puts the tick back when the server cannot keep it', async () => {
    const setWatched = vi.fn().mockRejectedValue(new Error('Could not save.'));
    mount(fakeApi({ setWatched }), <WatchRepositories />);
    const box = await screen.findByRole('checkbox', { name: 'Watch octo/one' });
    expect(box).not.toBeChecked();
    await userEvent.click(box);
    expect(await screen.findByText(/could not save/i)).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Watch octo/one' })).not.toBeChecked();
    expect(setWatched).toHaveBeenCalledWith('a1', ['octo/one'], true);
  });

  it('keeps the tick when the server saves it', async () => {
    const api = fakeApi();
    mount(api, <WatchRepositories />);
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Watch octo/two' }));
    await waitFor(() => expect(api.setWatched).toHaveBeenCalledWith('a1', ['octo/two'], true));
    expect(screen.getByRole('checkbox', { name: 'Watch octo/two' })).toBeChecked();
  });
});

describe('Sign in with GitHub', () => {
  const flow = { id: 'f1', userCode: 'WDJB-MJHT', verificationUri: 'https://github.com/login/device', expiresAt: '2026-12-08T12:15:00Z' };

  it('explains how to get a client ID and saves the one you paste', async () => {
    const api = fakeApi({}, { ...configured, oauth: { github: { configured: false, source: null } } });
    mount(api, <Accounts />);
    expect(await screen.findByText(/Enable Device Flow/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign in with GitHub' })).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Client ID'), 'Iv1.testclient');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.saveGithubClientId).toHaveBeenCalledWith('Iv1.testclient'));
  });

  it('shows the code, waits, and signs in when GitHub approves', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const checkSignIn = vi.fn().mockResolvedValueOnce({ status: 'pending' }).mockResolvedValueOnce({ status: 'done', account });
    const api = fakeApi({ startSignIn: vi.fn().mockResolvedValue(flow), checkSignIn }, configured);
    mount(api, <Accounts />);
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(await screen.findByRole('button', { name: 'Sign in with GitHub' }));
    expect(await screen.findByText('WDJB-MJHT')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open github.com' })).toHaveAttribute('href', flow.verificationUri);
    await vi.advanceTimersByTimeAsync(3000);
    expect(screen.getByText('WDJB-MJHT')).toBeInTheDocument();
    await vi.advanceTimersByTimeAsync(3000);
    expect(await screen.findByText(/Signed in as/)).toHaveTextContent('octo');
    expect(screen.queryByText('WDJB-MJHT')).not.toBeInTheDocument();
  });

  it('says so when the sign-in is turned down, and offers to try again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = fakeApi({ startSignIn: vi.fn().mockResolvedValue(flow), checkSignIn: vi.fn().mockResolvedValue({ status: 'denied' }) }, configured);
    mount(api, <Accounts />);
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(await screen.findByRole('button', { name: 'Sign in with GitHub' }));
    await vi.advanceTimersByTimeAsync(3000);
    expect(await screen.findByText(/did not approve/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in with GitHub' })).toBeInTheDocument();
  });

  it('shows why GitHub could not start the sign-in', async () => {
    const api = fakeApi({ startSignIn: vi.fn().mockRejectedValue(new Error('Device Flow is off for this OAuth app.')) }, configured);
    mount(api, <Accounts />);
    await userEvent.click(await screen.findByRole('button', { name: 'Sign in with GitHub' }));
    expect(await screen.findByText(/Device Flow is off/)).toBeInTheDocument();
  });
});
