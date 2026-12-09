// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppState, PullRequest, PullRequests } from '../../shared/types';
import type { Api } from '../../web/src/api';
import { App } from '../../web/src/App';
import { AppProvider } from '../../web/src/context';

const state: AppState = {
  git: false,
  accounts: [{ id: 'a1', provider: 'github', baseUrl: 'https://api.github.com', login: 'octo', name: null, avatarUrl: null, addedAt: '2026-01-01T00:00:00Z', scopes: null }],
  watched: 1,
  oauth: { github: { configured: false, source: null } },
};
const pull = (over: Partial<PullRequest> = {}): PullRequest => ({
  id: '5', accountId: 'a1', repoId: 'o/r', repoName: 'o/r', provider: 'github', number: 5, title: 'Add a thing', author: 'ada', branch: 'feat/thing', base: 'main', draft: false,
  createdAt: '2026-12-01T10:00:00Z', updatedAt: new Date(Date.now() - 3 * 60_000).toISOString(), url: 'https://github.com/o/r/pull/5', checks: 'passing', review: 'approved', ...over,
});
const result = (over: Partial<PullRequests> = {}): PullRequests => ({ pulls: [pull()], problems: [], fetchedAt: new Date().toISOString(), watched: 1, ...over });

function open(pulls: Api['pulls'], appState: AppState = state) {
  const api = { state: vi.fn().mockResolvedValue(appState), activity: vi.fn().mockResolvedValue({ runs: [], problems: [], fetchedAt: '', watched: 0 }), pulls } as unknown as Api;
  render(
    <MemoryRouter initialEntries={['/pulls']}>
      <AppProvider api={api} poll={false}>
        <App />
      </AppProvider>
    </MemoryRouter>,
  );
}
afterEach(cleanup);

describe('the Pull requests page', () => {
  it('lists open pull requests with where they go, who wrote them, their checks, their review and when they changed', async () => {
    open(vi.fn().mockResolvedValue(result()));
    const table = await screen.findByRole('table', { name: /pull requests/i });
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent?.trim())).toEqual(['Pull request', 'Branch', 'Author', 'Checks', 'Review', 'Updated']);
    const row = within(table).getAllByRole('row')[1];
    const link = within(row).getByRole('link', { name: 'Add a thing' });
    expect(link).toHaveAttribute('href', 'https://github.com/o/r/pull/5');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', expect.stringContaining('noreferrer'));
    expect(within(row).getByText('o/r #5')).toBeInTheDocument();
    expect(within(row).getByText('feat/thing')).toBeInTheDocument();
    expect(within(row).getByText('main')).toBeInTheDocument();
    expect(within(row).getByText('ada')).toBeInTheDocument();
    expect(within(row).getByText('Passing')).toBeInTheDocument();
    expect(within(row).getByText('Approved')).toBeInTheDocument();
    expect(within(row).getByText('3 min ago')).toBeInTheDocument();
  });

  it.each([
    ['failing', 'Failing'],
    ['pending', 'Running'],
  ] as const)('says %s checks in words', async (checks, word) => {
    open(vi.fn().mockResolvedValue(result({ pulls: [pull({ checks })] })));
    expect(await screen.findByText(word)).toBeInTheDocument();
  });

  it.each([
    ['changes-requested', 'Changes requested'],
    ['review-required', 'Review needed'],
  ] as const)('says a review that is %s in words', async (review, word) => {
    open(vi.fn().mockResolvedValue(result({ pulls: [pull({ review })] })));
    expect(await screen.findByText(word)).toBeInTheDocument();
  });

  it('shows a dash where there are no checks and no review, and marks a draft', async () => {
    open(vi.fn().mockResolvedValue(result({ pulls: [pull({ checks: 'none', review: 'none', draft: true })] })));
    const row = (await screen.findAllByRole('row'))[1];
    expect(within(row).getAllByText('–')).toHaveLength(2);
    expect(within(row).getByText('Draft')).toBeInTheDocument();
  });

  it('says there are none, rather than showing an empty table', async () => {
    open(vi.fn().mockResolvedValue(result({ pulls: [] })));
    expect(await screen.findByText('No open pull requests.')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('points to the repositories when none are watched', async () => {
    open(vi.fn().mockResolvedValue(result({ pulls: [], watched: 0 })));
    expect(await screen.findByRole('link', { name: 'Choose repositories' })).toHaveAttribute('href', '/settings/repositories');
  });

  it('reports a repository that could not be read, and still shows the others', async () => {
    open(vi.fn().mockResolvedValue(result({ problems: [{ accountId: 'a1', repoName: 'o/gone', code: 'not-found', message: 'It is gone.' }] })));
    expect(await screen.findByRole('alert')).toHaveTextContent('o/gone: It is gone.');
    expect(screen.getByRole('link', { name: 'Add a thing' })).toBeInTheDocument();
  });

  it('says what went wrong, and tries again on request', async () => {
    const pulls = vi.fn().mockRejectedValueOnce(new Error('Could not reach the server.')).mockResolvedValueOnce(result());
    open(pulls);
    expect(await screen.findByText(/Could not reach the server/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /try again|retry/i }));
    expect(await screen.findByRole('link', { name: 'Add a thing' })).toBeInTheDocument();
  });

  it('is a tab in the header, after the ones for repositories and activity, and Git stays', async () => {
    open(vi.fn().mockResolvedValue(result()), { ...state, git: true });
    const nav = within(await screen.findByRole('navigation', { name: 'Sections' }));
    expect(nav.getAllByRole('link').map((a) => a.textContent?.trim())).toEqual(['Repositories', 'Activity', 'Pull requests', 'Git']);
  });

  it('asks for a fresh answer when the page is opened again by the refresh button', async () => {
    const pulls = vi.fn().mockResolvedValue(result());
    open(pulls);
    await screen.findByRole('link', { name: 'Add a thing' });
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await vi.waitFor(() => expect(pulls).toHaveBeenCalledWith(true));
  });
});
