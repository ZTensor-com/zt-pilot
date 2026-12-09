// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AccountInfo, Activity as ActivityData, AppState, Problem } from '../../shared/types';
import type { Api } from '../../web/src/api';
import { AppProvider } from '../../web/src/context';
import { Activity } from '../../web/src/pages/Activity';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const github: AccountInfo = { id: 'a1', provider: 'github', baseUrl: 'https://api.github.com', login: 'octo', name: null, avatarUrl: null, addedAt: '2026-01-01T00:00:00Z', scopes: null };
const gitlab: AccountInfo = { ...github, id: 'a2', provider: 'gitlab', baseUrl: 'https://gitlab.com', login: 'cy' };
const flow = { id: 'f1', userCode: 'WDJB-MJHT', verificationUri: 'https://github.com/login/device', expiresAt: '2099-12-08T12:15:00Z' };
const refused = (accountId: string, over: Partial<Problem> = {}): Problem => ({ accountId, repoName: '', code: 'unauthorized', message: 'The token was rejected. It may have expired or been revoked.', ...over });

function open(problems: Problem[], accounts: AccountInfo[] = [github], configured = true, over: Partial<Api> = {}) {
  const state: AppState = { git: false, accounts, watched: 1, oauth: { github: { configured, source: configured ? 'saved' : null } } };
  const data = (list: Problem[]): ActivityData => ({ runs: [], problems: list, fetchedAt: new Date().toISOString(), watched: 1 });
  const api = {
    state: vi.fn().mockResolvedValue(state),
    activity: vi.fn().mockResolvedValueOnce(data(problems)).mockResolvedValue(data([])),
    startSignIn: vi.fn().mockResolvedValue(flow),
    checkSignIn: vi.fn().mockResolvedValue({ status: 'done', account: github }),
    ...over,
  } as unknown as Api;
  vi.useFakeTimers({ shouldAdvanceTime: true });
  render(
    <MemoryRouter>
      <AppProvider api={api} poll={false}>
        <Activity />
      </AppProvider>
    </MemoryRouter>,
  );
  return { api, user: userEvent.setup({ advanceTimers: vi.advanceTimersByTime }) };
}

describe('a rejected token', () => {
  it('offers to sign in again as that account, shows the code, and reads the activity again once approved', async () => {
    const { api, user } = open([refused('a1')]);
    await user.click(await screen.findByRole('button', { name: 'Sign in again as octo' }));
    expect(api.startSignIn).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('WDJB-MJHT')).toBeInTheDocument();
    await vi.advanceTimersByTimeAsync(3000);
    await vi.waitFor(() => expect(api.activity).toHaveBeenCalledWith(true));
    await vi.waitFor(() => expect(screen.queryByText(/token was rejected/)).not.toBeInTheDocument());
  });

  it('still links to the accounts page', async () => {
    open([refused('a1')]);
    expect(await screen.findByRole('link', { name: 'Check the accounts' })).toHaveAttribute('href', '/settings/accounts');
  });

  it('gives each rejected account its own button', async () => {
    open([refused('a1'), refused('a3')], [github, { ...github, id: 'a3', login: 'octo2' }]);
    expect(await screen.findByRole('button', { name: 'Sign in again as octo' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in again as octo2' })).toBeInTheDocument();
  });

  it('says so, and keeps the banner, when you approve as a different GitHub account', async () => {
    const other = { ...github, id: 'a9', login: 'someone-else' };
    const { api, user } = open([refused('a1')], [github], true, { checkSignIn: vi.fn().mockResolvedValue({ status: 'done', account: other }) });
    await user.click(await screen.findByRole('button', { name: 'Sign in again as octo' }));
    await vi.advanceTimersByTimeAsync(3000);
    expect(await screen.findByText(/signed in as someone-else, not octo/i)).toBeInTheDocument();
    expect(screen.getByText(/token was rejected/)).toBeInTheDocument();
    expect(api.activity).not.toHaveBeenCalledWith(true);
  });

  it('compares the names without caring about capital letters', async () => {
    const { api, user } = open([refused('a1')], [{ ...github, login: 'Octo' }], true, { checkSignIn: vi.fn().mockResolvedValue({ status: 'done', account: { ...github, login: 'octo' } }) });
    await user.click(await screen.findByRole('button', { name: 'Sign in again as Octo' }));
    await vi.advanceTimersByTimeAsync(3000);
    await vi.waitFor(() => expect(api.activity).toHaveBeenCalledWith(true));
  });

  it('has no button when sign-in with GitHub is not set up, and points to the accounts page', async () => {
    open([refused('a1')], [github], false);
    expect(await screen.findByText(/token was rejected/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /sign in again/i })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Check the accounts' })).toBeInTheDocument();
  });

  it('has no button for a GitLab token, which is pasted, not approved', async () => {
    open([refused('a2')], [gitlab]);
    expect(await screen.findByText(/token was rejected/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /sign in again/i })).not.toBeInTheDocument();
  });

  it('has no button for other problems, such as a rate limit or one repository that is gone', async () => {
    open([refused('a1', { code: 'rate-limited', message: 'Slow down.' }), refused('a1', { code: 'unauthorized', repoName: 'o/r', message: 'Nope.' }), refused('a1', { code: 'not-found', repoName: 'o/gone', message: 'Gone.' })]);
    expect(await screen.findByText(/Slow down/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /sign in again/i })).not.toBeInTheDocument();
  });

  it('shows why GitHub could not start the sign-in, and lets you try again', async () => {
    const { user } = open([refused('a1')], [github], true, { startSignIn: vi.fn().mockRejectedValueOnce(new Error('Device Flow is off for this OAuth app.')).mockResolvedValue(flow) });
    await user.click(await screen.findByRole('button', { name: 'Sign in again as octo' }));
    expect(await screen.findByText(/Device Flow is off/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Sign in again as octo' }));
    expect(await screen.findByText('WDJB-MJHT')).toBeInTheDocument();
  });
});
