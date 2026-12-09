// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountInfo, AppState } from '../../shared/types';
import type { Api } from '../../web/src/api';
import { App } from '../../web/src/App';
import { AppProvider } from '../../web/src/context';
import pkg from '../../package.json';
import { applyTheme, readPreference, resolveTheme, THEME_KEY } from '../../web/src/theme';

const account: AccountInfo = { id: 'a1', provider: 'github', baseUrl: 'https://api.github.com', login: 'octo', name: null, avatarUrl: null, addedAt: '2026-01-01T00:00:00Z', scopes: null };
const withAccount: AppState = { git: false, accounts: [account], watched: 0, oauth: { github: { configured: false, source: null } } };
const empty: AppState = { git: false, accounts: [], watched: 0, oauth: { github: { configured: false, source: null } } };

const fakeApi = (state: AppState): Api =>
  ({
    state: vi.fn().mockResolvedValue(state),
    addAccount: vi.fn(),
    removeAccount: vi.fn(),
    repos: vi.fn().mockResolvedValue([]),
    setWatched: vi.fn(),
    activity: vi.fn().mockResolvedValue({ runs: [], problems: [], fetchedAt: new Date().toISOString(), watched: 0 }),
    run: vi.fn(),
    startSignIn: vi.fn(),
    checkSignIn: vi.fn(),
    saveGithubClientId: vi.fn(),
    git: {},
  }) as unknown as Api;

const open = (path: string, state: AppState = withAccount) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <AppProvider api={fakeApi(state)} poll={false}>
        <App />
      </AppProvider>
    </MemoryRouter>,
  );

/** A device whose colour scheme preference a test sets and can flip. */
function device(light: boolean) {
  const listeners = new Set<() => void>();
  const query = { matches: light, addEventListener: (_: string, fn: () => void) => listeners.add(fn), removeEventListener: (_: string, fn: () => void) => listeners.delete(fn) };
  vi.stubGlobal('matchMedia', () => query);
  return {
    flip(next: boolean) {
      query.matches = next;
      listeners.forEach((fn) => fn());
    },
  };
}

beforeEach(() => {
  window.localStorage.clear();
  document.documentElement.setAttribute('data-theme', 'dark');
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the header', () => {
  it('has Activity, a refresh button and an account menu that holds Settings, and no longer lists Repositories or Accounts', async () => {
    open('/');
    const bar = within(await screen.findByRole('banner'));
    expect(bar.getByRole('link', { name: 'Activity' })).toBeInTheDocument();
    expect(bar.getByRole('button', { name: /refresh/i })).toBeInTheDocument();
    expect(bar.queryByRole('link', { name: 'Settings' })).not.toBeInTheDocument();
    await userEvent.click(bar.getByRole('button', { name: 'Account menu' }));
    expect(screen.getByRole('menuitem', { name: 'Settings' })).toHaveAttribute('href', '/settings');
    expect(bar.queryByRole('link', { name: 'Repositories' })).not.toBeInTheDocument();
    expect(bar.queryByRole('link', { name: 'Accounts' })).not.toBeInTheDocument();
  });

  it('offers no sample data anywhere, even before an account is added', async () => {
    open('/', empty);
    expect(await screen.findByRole('link', { name: 'Add an account' })).toHaveAttribute('href', '/settings/accounts');
    expect(screen.queryByText(/sample/i)).not.toBeInTheDocument();
  });
});

describe('settings', () => {
  it('opens on Accounts, with the way to add one', async () => {
    open('/settings');
    expect(await screen.findByRole('heading', { name: 'Accounts', level: 2 })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Add an account' })).toBeInTheDocument();
    const rail = within(screen.getByRole('navigation', { name: 'Settings sections' }));
    expect(rail.getAllByRole('link').map((a) => a.textContent)).toEqual(['Accounts', 'Repositories', 'Notifications', 'Appearance', 'About']);
    expect(rail.getByRole('link', { name: 'Accounts' })).toHaveClass('active');
  });

  it('chooses repositories on its own tab', async () => {
    open('/settings/repositories');
    expect(await screen.findByRole('heading', { name: 'Repositories', level: 2 })).toBeInTheDocument();
  });

  it('keeps the old addresses working, query and all', async () => {
    open('/repositories?account=a1');
    expect(await screen.findByRole('heading', { name: 'Repositories', level: 2 })).toBeInTheDocument();
    cleanup();
    open('/accounts');
    expect(await screen.findByRole('heading', { name: 'Accounts', level: 2 })).toBeInTheDocument();
  });
});

describe('theme', () => {
  it('starts on the system theme and shows what the device prefers', async () => {
    device(true);
    open('/settings/appearance');
    expect(await screen.findByRole('radio', { name: /System/ })).toBeChecked();
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
  });

  it('switches at once, remembers the choice, and ignores the device once it is chosen', async () => {
    const phone = device(true);
    open('/settings/appearance');
    await userEvent.click(await screen.findByRole('radio', { name: /Dark/ }));
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
    expect(window.localStorage.getItem(THEME_KEY)).toBe('dark');
    phone.flip(true);
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
    await userEvent.click(screen.getByRole('radio', { name: /Light/ }));
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
  });

  it('follows the device while on System, as it changes', async () => {
    const phone = device(false);
    open('/settings/appearance');
    expect(await screen.findByRole('radio', { name: /System/ })).toBeChecked();
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
    phone.flip(true);
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
  });

  it('comes back with the saved choice, and falls back to System for anything else', () => {
    window.localStorage.setItem(THEME_KEY, 'light');
    expect(readPreference()).toBe('light');
    window.localStorage.setItem(THEME_KEY, 'purple');
    expect(readPreference()).toBe('system');
  });

  it('resolves System without matchMedia to dark', () => {
    vi.stubGlobal('matchMedia', undefined);
    expect(resolveTheme('system')).toBe('dark');
    expect(applyTheme('light')).toBe('light');
  });
});

describe('About', () => {
  it('shows the version of the app that is running, the same one the installer carries', async () => {
    open('/settings/about');
    expect(await screen.findByRole('heading', { name: 'About', level: 2 })).toBeInTheDocument();
    expect(screen.getByText('Version')).toBeInTheDocument();
    expect(screen.getByText(pkg.version)).toBeInTheDocument();
  });

  it('says where the data is kept, and links to the release notes', async () => {
    open('/settings/about');
    await screen.findByRole('heading', { name: 'About', level: 2 });
    expect(screen.getByText(/\.zt-pilot/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Release notes' })).toHaveAttribute('href', 'https://github.com/ZTensor-com/zt-pilot/releases');
  });

  it('is in the settings list, so the version is never far away', async () => {
    open('/settings/appearance');
    await screen.findByRole('heading', { name: 'Appearance', level: 2 });
    expect(within(screen.getByRole('navigation', { name: 'Settings sections' })).getByRole('link', { name: 'About' })).toHaveAttribute('href', '/settings/about');
  });
});
