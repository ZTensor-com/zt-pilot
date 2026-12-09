// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Activity, AppState, RunSummary } from '../../shared/types';
import type { Api } from '../../web/src/api';
import { App } from '../../web/src/App';
import { AppProvider, useApp } from '../../web/src/context';
import { NOTIFY_KEY } from '../../web/src/lib/notify';

const state: AppState = { git: false, accounts: [], watched: 1, oauth: { github: { configured: false, source: null } } };
const run = (over: Partial<RunSummary> = {}): RunSummary => ({
  id: '1', accountId: 'a1', repoId: 'o/r', repoName: 'o/r', provider: 'github', workflow: 'CI', title: 'Fix', branch: 'main', defaultBranch: 'main',
  sha: 'abcdef1234567', version: null, event: 'push', actor: 'ada', status: 'running', createdAt: '2026-12-09T10:00:00Z', startedAt: null, durationMs: null, attempt: 1, url: 'https://x.test', ...over,
});
const activity = (runs: RunSummary[], fetchedAt: string): Activity => ({ runs, problems: [], fetchedAt, watched: 1 });

function desktop() {
  const bridge = { token: '', pickFolder: vi.fn(), reveal: vi.fn(), notify: vi.fn().mockResolvedValue(true), setBadge: vi.fn().mockResolvedValue(undefined), onOpen: vi.fn(() => () => undefined) };
  vi.stubGlobal('ztPilot', bridge);
  window.ztPilot = bridge as unknown as Window['ztPilot'];
  return bridge;
}

function Again() {
  const { refreshActivity } = useApp();
  return <button onClick={() => void refreshActivity(true)}>look again</button>;
}

function mount(answers: Activity[], path = '/') {
  const api = { state: vi.fn().mockResolvedValue(state), activity: vi.fn() } as unknown as Api & { activity: ReturnType<typeof vi.fn> };
  for (const a of answers) api.activity.mockResolvedValueOnce(a);
  render(
    <MemoryRouter initialEntries={[path]}>
      <AppProvider api={api} poll={false}>
        <Again />
        <App />
      </AppProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete window.ztPilot;
});

describe('notifications in the desktop app', () => {
  it('stays quiet at the first look, then tells you when a run on the default branch fails', async () => {
    const bridge = desktop();
    mount([activity([run()], '2026-12-09T10:00:00Z'), activity([run({ status: 'failed' })], '2026-12-09T10:01:00Z')]);
    await screen.findByText('look again');
    await vi.waitFor(() => expect(bridge.setBadge).toHaveBeenCalledWith(0));
    expect(bridge.notify).not.toHaveBeenCalled();
    await userEvent.click(screen.getByText('look again'));
    await vi.waitFor(() => expect(bridge.notify).toHaveBeenCalledTimes(1));
    expect(bridge.notify).toHaveBeenCalledWith(expect.objectContaining({ title: 'Failed: o/r', path: '/run?account=a1&repo=o%2Fr&run=1' }));
    expect(bridge.setBadge).toHaveBeenLastCalledWith(1);
  });

  it('says nothing, and shows no number, when the person turned notifications off', async () => {
    window.localStorage.setItem(NOTIFY_KEY, 'off');
    const bridge = desktop();
    mount([activity([run()], '2026-12-09T10:00:00Z'), activity([run({ status: 'failed' })], '2026-12-09T10:01:00Z')]);
    await screen.findByText('look again');
    await userEvent.click(screen.getByText('look again'));
    await vi.waitFor(() => expect(bridge.setBadge).toHaveBeenCalledTimes(2));
    expect(bridge.notify).not.toHaveBeenCalled();
    expect(bridge.setBadge).toHaveBeenLastCalledWith(0);
  });

  it('opens the run when a notification is clicked', async () => {
    const bridge = desktop();
    mount([activity([], '2026-12-09T10:00:00Z')]);
    await screen.findByText('look again');
    const open = (bridge.onOpen.mock.calls[0] as unknown as [(path: string) => void])[0];
    act(() => open('/settings/appearance'));
    expect(await screen.findByRole('heading', { name: 'Appearance' })).toBeInTheDocument();
  });

  it('ignores a click path that does not stay in the app', async () => {
    const bridge = desktop();
    mount([activity([], '2026-12-09T10:00:00Z')]);
    await screen.findByText('look again');
    const open = (bridge.onOpen.mock.calls[0] as unknown as [(path: string) => void])[0];
    act(() => open('//evil.test/x'));
    act(() => open('https://evil.test'));
    expect(screen.queryByText(/no such page/i)).not.toBeInTheDocument();
  });
});

describe('the Notifications setting', () => {
  it('lets you choose how much to hear, and keeps the choice', async () => {
    desktop();
    mount([activity([], '2026-12-09T10:00:00Z')], '/settings/notifications');
    expect(await screen.findByRole('radio', { name: /Only what needs me/ })).toBeChecked();
    await userEvent.click(screen.getByRole('radio', { name: /Every result/ }));
    expect(window.localStorage.getItem(NOTIFY_KEY)).toBe('all');
    await userEvent.click(screen.getByRole('radio', { name: /Off/ }));
    expect(window.localStorage.getItem(NOTIFY_KEY)).toBe('off');
  });

  it('is part of the desktop app, and says so in the browser', async () => {
    mount([activity([], '2026-12-09T10:00:00Z')], '/settings/notifications');
    expect(await screen.findByText(/part of the desktop app/i)).toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
  });
});
