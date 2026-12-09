// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Commit, GitStatus, LocalRepo, PushPreview, StatusEntry } from '../../shared/git';
import type { AccountInfo, AppState } from '../../shared/types';
import { ApiError, type Api } from '../../web/src/api';
import { App } from '../../web/src/App';
import { CodePage, gitUsable } from '../../web/src/code/CodePage';
import { AppProvider } from '../../web/src/context';

const account: AccountInfo = { id: 'a1', provider: 'github', baseUrl: 'https://api.github.com', login: 'octo', name: null, avatarUrl: null, addedAt: '2026-01-01T00:00:00Z', scopes: null };
const desktop = (git: boolean): AppState => ({ git, accounts: [account], watched: 0, oauth: { github: { configured: false, source: null } } });

const repo: LocalRepo = { id: 'r1', path: '/Users/me/pilot', name: 'pilot', missing: false, link: { accountId: 'a1', fullName: 'octo/pilot', host: 'github.com', remote: 'origin', candidates: [] } };

const entry = (path: string, over: Partial<StatusEntry> = {}): StatusEntry => ({ path, index: null, worktree: 'modified', conflict: false, submodule: false, ...over });
const status = (over: Partial<GitStatus> = {}): GitStatus => ({ branch: 'main', detached: false, head: 'a'.repeat(40), hasCommits: true, upstream: 'origin/main', ahead: 0, behind: 0, entries: [], truncated: false, inProgress: null, ...over });
const commit = (sha: string, subject: string): Commit => ({ sha, short: sha.slice(0, 7), parents: [], author: 'Ada', email: 'ada@example.invalid', date: '2026-12-01T10:00:00Z', subject, refs: [] });

/** The git half of the fake API. Each test overrides only what it looks at. */
function fakeGit(over: Record<string, unknown> = {}) {
  return {
    info: vi.fn().mockResolvedValue({ version: '2.45.0', lfs: false }),
    repos: vi.fn().mockResolvedValue([repo]),
    addRepo: vi.fn(),
    removeRepo: vi.fn().mockResolvedValue(undefined),
    link: vi.fn(),
    clone: vi.fn(),
    init: vi.fn(),
    version: vi.fn().mockResolvedValue({ version: 1 }),
    status: vi.fn().mockResolvedValue(status()),
    log: vi.fn().mockResolvedValue([]),
    commit: vi.fn(),
    diff: vi.fn().mockResolvedValue({ files: [], truncated: false }),
    branches: vi.fn().mockResolvedValue([{ name: 'main', sha: 'a'.repeat(40), upstream: 'origin/main', ahead: 0, behind: 0, gone: false, current: true, remote: false, subject: 'start', date: '2026-12-01T10:00:00Z' }]),
    identity: vi.fn().mockResolvedValue({ name: 'Ada', email: 'ada@example.invalid' }),
    runs: vi.fn().mockResolvedValue({}),
    remotes: vi.fn().mockResolvedValue([]),
    pushPreview: vi.fn().mockResolvedValue({ branch: 'main', remote: 'origin', upstream: 'origin/main', commits: [], files: [], toDefaultBranch: true, workflows: [], notes: [] } satisfies PushPreview),
    operations: vi.fn().mockResolvedValue([]),
    act: vi.fn().mockResolvedValue({ ok: true, version: 2, result: null }),
    ...over,
  };
}

const fakeApi = (git: ReturnType<typeof fakeGit>, state: AppState = desktop(true)): Api =>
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
    git,
  }) as unknown as Api;

const open = (path: string, api: Api) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <AppProvider api={api} poll={false}>
        <Routes>
          <Route path="/code/*" element={<CodePage poll={false} />} />
        </Routes>
      </AppProvider>
    </MemoryRouter>,
  );

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe('the Git section is only in the desktop app', () => {
  it('shows a Git link in the header only when the server offers Git', async () => {
    render(
      <MemoryRouter initialEntries={['/']}>
        <AppProvider api={fakeApi(fakeGit(), desktop(false))} poll={false}>
          <App />
        </AppProvider>
      </MemoryRouter>,
    );
    await screen.findByRole('banner');
    expect(within(screen.getByRole('banner')).queryByRole('link', { name: 'Git' })).not.toBeInTheDocument();
    cleanup();
    render(
      <MemoryRouter initialEntries={['/']}>
        <AppProvider api={fakeApi(fakeGit(), desktop(true))} poll={false}>
          <App />
        </AppProvider>
      </MemoryRouter>,
    );
    expect(await within(await screen.findByRole('banner')).findByRole('link', { name: 'Git' })).toHaveAttribute('href', '/code');
    expect(within(screen.getByRole('banner')).queryByRole('link', { name: /Code/ })).not.toBeInTheDocument();
    expect(within(screen.getByRole('banner')).getByRole('link', { name: 'Git' })).toHaveAttribute('title', 'Commit, push, pull and branch the repositories on this Mac');
  });

  it('explains itself in the browser instead of calling an API that is not there', async () => {
    const git = fakeGit();
    open('/code', fakeApi(git, desktop(false)));
    expect(await screen.findByText(/part of the desktop app/)).toBeInTheDocument();
    expect(git.repos).not.toHaveBeenCalled();
  });
});

describe('Git on this computer', () => {
  it('says so, with a link, when Git is not installed', async () => {
    const git = fakeGit({ info: vi.fn().mockResolvedValue({ version: null, lfs: false }) });
    open('/code', fakeApi(git));
    expect(await screen.findByText('Git is not installed')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Get Git' })).toHaveAttribute('href', 'https://git-scm.com/downloads');
  });

  it('says so when Git is older than the 2.25 the app relies on', async () => {
    open('/code', fakeApi(fakeGit({ info: vi.fn().mockResolvedValue({ version: '2.24.3', lfs: false }) })));
    expect(await screen.findByText('Your Git is too old')).toBeInTheDocument();
    expect(screen.getByText(/needs Git 2\.25 or newer/)).toBeInTheDocument();
  });

  it('reads Apple and Windows version strings', () => {
    expect(gitUsable('2.39.5 (Apple Git-154)')).toBe(true);
    expect(gitUsable('2.45.1.windows.1')).toBe(true);
    expect(gitUsable('2.25.0')).toBe(true);
    expect(gitUsable('1.9.5')).toBe(false);
  });
});

describe('the repository list', () => {
  it('invites you to add the first repository', async () => {
    open('/code', fakeApi(fakeGit({ repos: vi.fn().mockResolvedValue([]) })));
    expect(await screen.findByRole('button', { name: 'Add a repository' })).toBeInTheDocument();
  });

  it('opens a folder and lands on its changes', async () => {
    const addRepo = vi.fn().mockResolvedValue(repo);
    const repos = vi.fn().mockResolvedValueOnce([]).mockResolvedValue([repo]);
    open('/code', fakeApi(fakeGit({ addRepo, repos })));
    await userEvent.click(await screen.findByRole('button', { name: 'Add a repository' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Add a repository' }));
    expect(dialog.getByRole('button', { name: 'Add' })).toBeDisabled();
    await userEvent.type(dialog.getByLabelText('Folder'), '/Users/me/pilot');
    await userEvent.click(dialog.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(addRepo).toHaveBeenCalledWith('/Users/me/pilot'));
    expect(await screen.findByRole('heading', { name: 'pilot', level: 1 })).toBeInTheDocument();
  });

  it('offers to start a repository when the folder is not one', async () => {
    const addRepo = vi.fn().mockRejectedValue(new ApiError('That folder is not a Git repository.', 400));
    open('/code', fakeApi(fakeGit({ repos: vi.fn().mockResolvedValue([]), addRepo })));
    await userEvent.click(await screen.findByRole('button', { name: 'Add a repository' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Add a repository' }));
    await userEvent.type(dialog.getByLabelText('Folder'), '/tmp/plain');
    await userEvent.click(dialog.getByRole('button', { name: 'Add' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Start a repository in it instead' }));
    expect(screen.getByLabelText('First branch name')).toHaveValue('main');
  });

  it('says a missing folder is missing, and deletes nothing', async () => {
    open('/code/r1', fakeApi(fakeGit({ repos: vi.fn().mockResolvedValue([{ ...repo, missing: true }]) })));
    expect(await screen.findByText('pilot was not found')).toBeInTheDocument();
    expect(screen.getByText(/Nothing was deleted/)).toBeInTheDocument();
  });
});

describe('changes', () => {
  const dirty = status({ entries: [entry('src/app.ts'), entry('docs/notes.md', { index: 'added', worktree: null })] });

  it('lists staged and unstaged files apart, and stages one file by name', async () => {
    const git = fakeGit({ status: vi.fn().mockResolvedValue(dirty) });
    open('/code/r1/changes', fakeApi(git));
    expect(await screen.findByRole('region', { name: 'Staged changes' })).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Unstaged changes' })).getByText('app.ts')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Stage src/app.ts' }));
    await waitFor(() => expect(git.act).toHaveBeenCalledWith('r1', { type: 'stage', paths: ['src/app.ts'] }));
  });

  it('commits what is staged with the message typed, and clears the box', async () => {
    const git = fakeGit({ status: vi.fn().mockResolvedValue(dirty) });
    open('/code/r1/changes', fakeApi(git));
    const send = await screen.findByRole('button', { name: 'Commit 1 file' });
    expect(send).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Commit message'), 'Add the notes');
    await userEvent.click(send);
    await waitFor(() => expect(git.act).toHaveBeenCalledWith('r1', { type: 'commit', message: 'Add the notes', amend: false, signoff: false, noVerify: false }));
    await waitFor(() => expect(screen.getByLabelText('Commit message')).toHaveValue(''));
  });

  it('does not offer to commit with nothing staged, and says why', async () => {
    open('/code/r1/changes', fakeApi(fakeGit({ status: vi.fn().mockResolvedValue(status({ entries: [entry('a.txt')] })) })));
    const send = await screen.findByRole('button', { name: 'Commit' });
    expect(send).toBeDisabled();
    expect(send).toHaveAttribute('title', 'Stage something to commit.');
  });

  it('tells you when Git does not know who you are', async () => {
    open('/code/r1/changes', fakeApi(fakeGit({ identity: vi.fn().mockResolvedValue({ name: null, email: null }) })));
    expect(await screen.findByText(/does not know who you are/)).toBeInTheDocument();
  });

  it('asks before discarding, and retries with the yes when the person agrees', async () => {
    const confirm = { title: 'Discard changes to src/app.ts?', detail: 'This cannot be undone, but a snapshot is kept.', typed: null, preview: null };
    const act = vi.fn().mockRejectedValueOnce(new ApiError('Needs a yes.', 409, confirm)).mockResolvedValue({ ok: true, version: 3, result: null });
    open('/code/r1/changes', fakeApi(fakeGit({ status: vi.fn().mockResolvedValue(dirty), act })));
    await userEvent.click(await screen.findByRole('button', { name: 'Discard changes to src/app.ts' }));
    const dialog = within(await screen.findByRole('dialog', { name: confirm.title }));
    expect(dialog.getByText(confirm.detail)).toBeInTheDocument();
    await userEvent.click(dialog.getByRole('button', { name: 'Go ahead' }));
    await waitFor(() => expect(act).toHaveBeenCalledTimes(2));
    expect(act).toHaveBeenLastCalledWith('r1', { type: 'discard', paths: ['src/app.ts'], includeStaged: false, confirmed: true });
  });

  it('changes nothing when the person cancels the question', async () => {
    const confirm = { title: 'Discard changes?', detail: '', typed: null, preview: null };
    const act = vi.fn().mockRejectedValue(new ApiError('Needs a yes.', 409, confirm));
    open('/code/r1/changes', fakeApi(fakeGit({ status: vi.fn().mockResolvedValue(dirty), act })));
    await userEvent.click(await screen.findByRole('button', { name: 'Discard changes to src/app.ts' }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(act).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('makes you type the branch name before a force push goes through', async () => {
    const confirm = { title: 'Force push main?', detail: 'This rewrites main on the remote.', typed: 'main', preview: null };
    const act = vi.fn().mockRejectedValueOnce(new ApiError('Needs a yes.', 409, confirm)).mockResolvedValue({ ok: true, version: 4, result: null });
    open('/code/r1/changes', fakeApi(fakeGit({ status: vi.fn().mockResolvedValue(status({ ahead: 1 })), act })));
    await userEvent.click(await screen.findByRole('button', { name: 'Push (1)' }));
    const dialog = within(await screen.findByRole('dialog', { name: confirm.title }));
    const go = dialog.getByRole('button', { name: 'Go ahead' });
    expect(go).toBeDisabled();
    await userEvent.type(dialog.getByLabelText(/Type/), 'mai');
    expect(go).toBeDisabled();
    await userEvent.type(dialog.getByLabelText(/Type/), 'n');
    await userEvent.click(go);
    await waitFor(() => expect(act).toHaveBeenLastCalledWith('r1', { type: 'push', confirmed: true, typed: 'main' }));
  });
});

describe('open a pull request', () => {
  const remotes = [{ name: 'origin', fetchUrl: 'https://github.com/octo/pilot.git', pushUrl: 'https://github.com/octo/pilot.git' }];
  const show = async (st: Partial<GitStatus>, list: unknown = remotes) => {
    const git = fakeGit({ status: vi.fn().mockResolvedValue(status(st)), remotes: vi.fn().mockResolvedValue(list) });
    open('/code/r1/changes', fakeApi(git));
    await screen.findByRole('button', { name: /^Push/ });
    return git;
  };

  it('links to the provider\'s page for a branch that has been pushed, and opens it outside the app', async () => {
    await show({ branch: 'feat/x', upstream: 'origin/feat/x', ahead: 0 });
    const link = await screen.findByRole('link', { name: 'Open pull request' });
    expect(link).toHaveAttribute('href', 'https://github.com/octo/pilot/compare/feat/x?expand=1');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', expect.stringContaining('noreferrer'));
  });

  it('waits until the commits are pushed, because the page would not show them', async () => {
    await show({ branch: 'feat/x', upstream: 'origin/feat/x', ahead: 2 });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole('link', { name: 'Open pull request' })).not.toBeInTheDocument();
  });

  it('is not offered on main, or on a branch with no remote branch', async () => {
    await show({ branch: 'main', upstream: 'origin/main', ahead: 0 });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole('link', { name: 'Open pull request' })).not.toBeInTheDocument();
    cleanup();
    await show({ branch: 'feat/x', upstream: null, ahead: 0 });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole('link', { name: 'Open pull request' })).not.toBeInTheDocument();
  });

  it('is not offered for a host that is not GitHub or GitLab', async () => {
    await show({ branch: 'feat/x', upstream: 'origin/feat/x', ahead: 0 }, [{ name: 'origin', fetchUrl: 'https://example.com/o/r.git', pushUrl: 'https://example.com/o/r.git' }]);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole('link', { name: 'Open pull request' })).not.toBeInTheDocument();
  });

  it('uses the remote the branch tracks, not just the first one', async () => {
    await show({ branch: 'feat/x', upstream: 'fork/feat/x', ahead: 0 }, [
      { name: 'origin', fetchUrl: 'https://github.com/octo/pilot.git', pushUrl: 'https://github.com/octo/pilot.git' },
      { name: 'fork', fetchUrl: 'https://github.com/me/pilot.git', pushUrl: 'https://github.com/me/pilot.git' },
    ]);
    expect(await screen.findByRole('link', { name: 'Open pull request' })).toHaveAttribute('href', 'https://github.com/me/pilot/compare/feat/x?expand=1');
  });
});

describe('push', () => {
  const preview: PushPreview = {
    branch: 'main',
    remote: 'origin',
    upstream: 'origin/main',
    commits: [commit('b'.repeat(40), 'Deploy it')],
    files: ['.github/workflows/deploy.yml'],
    toDefaultBranch: true,
    workflows: [{ name: 'Deploy', file: '.github/workflows/deploy.yml', provider: 'github', certainty: 'will', looksLikeDeploy: true, why: 'It runs on every push to main.' }],
    notes: [],
  };

  it('pushes straight away when nothing would start', async () => {
    const git = fakeGit({ status: vi.fn().mockResolvedValue(status({ ahead: 1 })) });
    open('/code/r1/changes', fakeApi(git));
    await userEvent.click(await screen.findByRole('button', { name: 'Push (1)' }));
    await waitFor(() => expect(git.act).toHaveBeenCalledWith('r1', { type: 'push' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows the workflow a push would start and waits for a click', async () => {
    const git = fakeGit({ status: vi.fn().mockResolvedValue(status({ ahead: 1 })), pushPreview: vi.fn().mockResolvedValue(preview) });
    open('/code/r1/changes', fakeApi(git));
    await userEvent.click(await screen.findByRole('button', { name: 'Push (1)' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText('Deploy')).toBeInTheDocument();
    expect(dialog.getByText('Looks like a deploy')).toBeInTheDocument();
    expect(git.act).not.toHaveBeenCalled();
    await userEvent.click(dialog.getByRole('button', { name: 'Push and start 1 workflow' }));
    await waitFor(() => expect(git.act).toHaveBeenCalledWith('r1', { type: 'push', confirmed: true }));
  });

  it('leaves everything as it was when the person backs out of that dialog', async () => {
    const git = fakeGit({ status: vi.fn().mockResolvedValue(status({ ahead: 1 })), pushPreview: vi.fn().mockResolvedValue(preview) });
    open('/code/r1/changes', fakeApi(git));
    await userEvent.click(await screen.findByRole('button', { name: 'Push (1)' }));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(git.act).not.toHaveBeenCalled();
  });

  it('disables Pull while the branch tracks nothing', async () => {
    open('/code/r1/changes', fakeApi(fakeGit({ status: vi.fn().mockResolvedValue(status({ upstream: null })) })));
    expect(await screen.findByRole('button', { name: 'Pull' })).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('Not on a remote yet');
  });

  it('shows what Git said when a command fails', async () => {
    const act = vi.fn().mockRejectedValue(new ApiError('The remote has new commits.', 409, undefined, { command: 'git push origin main', output: 'rejected (fetch first)' }));
    open('/code/r1/changes', fakeApi(fakeGit({ status: vi.fn().mockResolvedValue(status({ ahead: 1 })), act })));
    await userEvent.click(await screen.findByRole('button', { name: 'Push (1)' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The remote has new commits.');
    await userEvent.click(screen.getByRole('button', { name: 'Show what Git said' }));
    expect(screen.getByText(/git push origin main/)).toBeInTheDocument();
    expect(screen.getByText(/rejected \(fetch first\)/)).toBeInTheDocument();
  });
});

describe('history', () => {
  it('lists commits with the status of their workflow runs', async () => {
    const sha = 'c'.repeat(40);
    const git = fakeGit({
      log: vi.fn().mockResolvedValue([commit(sha, 'Fix the build'), commit('d'.repeat(40), 'Start')]),
      runs: vi.fn().mockResolvedValue({ [sha]: [{ id: '9', workflow: 'CI', status: 'failed', url: 'https://example.invalid/9', repoId: 'octo/pilot', accountId: 'a1' }] }),
    });
    open('/code/r1/history', fakeApi(git));
    expect(await screen.findByText('Fix the build')).toBeInTheDocument();
    const chip = await screen.findByRole('link', { name: '1 run, failed' });
    expect(chip).toHaveAttribute('href', '/run?account=a1&repo=octo%2Fpilot&run=9');
  });
});

describe('a merge in progress', () => {
  it('shows the banner with the way out, and blocks Continue while files are in conflict', async () => {
    const act = vi.fn().mockResolvedValue({ ok: true, version: 5, result: null });
    const st = status({ inProgress: 'merge', entries: [entry('a.txt', { conflict: true, worktree: 'conflicted', index: 'conflicted', conflictKind: 'UU' })] });
    open('/code/r1/changes', fakeApi(fakeGit({ status: vi.fn().mockResolvedValue(st), act })));
    const banner = within(await screen.findByText('A merge is in progress').then((e) => e.closest('.banner') as HTMLElement));
    expect(banner.getByText(/1 file needs your decision/)).toBeInTheDocument();
    expect(banner.getByRole('button', { name: 'Continue' })).toBeDisabled();
    await userEvent.click(banner.getByRole('button', { name: 'Abort' }));
    await waitFor(() => expect(act).toHaveBeenCalledWith('r1', { type: 'abort' }));
  });

  it('offers Continue once nothing is in conflict', async () => {
    open('/code/r1/changes', fakeApi(fakeGit({ status: vi.fn().mockResolvedValue(status({ inProgress: 'rebase', step: { current: 2, total: 5 } })) })));
    expect(await screen.findByText(/step 2 of 5/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Skip this step' })).toBeEnabled();
  });

  it('settles a conflict by taking one side', async () => {
    const act = vi.fn().mockResolvedValue({ ok: true, version: 6, result: null });
    const conflict = vi.fn().mockResolvedValue({ path: 'a.txt', current: 'mine\n', incoming: 'theirs\n', base: 'old\n', working: '<<<<<<< HEAD\nmine\n=======\ntheirs\n>>>>>>> x\n', binary: false });
    const st = status({ inProgress: 'merge', entries: [entry('a.txt', { conflict: true, worktree: 'conflicted', index: 'conflicted', conflictKind: 'UU' })] });
    open('/code/r1/changes', fakeApi(fakeGit({ status: vi.fn().mockResolvedValue(st), conflict, act })));
    await userEvent.click(await screen.findByRole('button', { name: /a\.txt/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Use the incoming side' }));
    await waitFor(() => expect(act).toHaveBeenCalledWith('r1', { type: 'resolve', path: 'a.txt', resolution: { use: 'incoming' } }));
    expect(screen.getByRole('button', { name: 'Save this result and mark it resolved' })).toBeDisabled();
  });
});

describe('the desktop bridge', () => {
  it('fills in the folder from the system picker when the app offers one', async () => {
    window.ztPilot = { token: 't', pickFolder: vi.fn().mockResolvedValue('/Users/me/chosen'), reveal: vi.fn(), notify: vi.fn(), setBadge: vi.fn(), quit: vi.fn(), onOpen: vi.fn(() => () => undefined) };
    try {
      open('/code', fakeApi(fakeGit({ repos: vi.fn().mockResolvedValue([]) })));
      await userEvent.click(await screen.findByRole('button', { name: 'Add a repository' }));
      await userEvent.click(screen.getByRole('button', { name: 'Choose a folder' }));
      await waitFor(() => expect(screen.getByLabelText('Folder')).toHaveValue('/Users/me/chosen'));
    } finally {
      delete window.ztPilot;
    }
  });
});
