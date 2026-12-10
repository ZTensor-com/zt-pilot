import type { Branch, Commit, CommitDetail, ConfirmRequest, ConflictVersions, Diff, GitAction, GitConfig, GitInfo, GitStatus, Identity, LfsInfo, LocalRepo, LogQuery, Operation, PushPreview, ReflogEntry, Remote, RunOnCommit, Stash, Submodule, Tag, TrashBatch, UndoSnapshot, BlameLine, Worktree } from '../../shared/git';
import type { AccountInfo, Activity, AppState, ProviderKind, PullRequests, RepoBranches, RepoInfo, RunDetail, SignInFlow, SignInResult } from '../../shared/types';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Set when the server wants the person's yes before it does this. */
    readonly confirm?: ConfirmRequest,
    /** For a Git failure: the command that ran and what it printed. */
    readonly detail?: { command: string; output: string },
  ) {
    super(message);
  }
}

async function request<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  const token = typeof window === 'undefined' ? undefined : window.ztPilot?.token;
  if (token) headers.authorization = `Bearer ${token}`;
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  let response: Response;
  try {
    response = await fetch(path, {
      method: init.method ?? 'GET',
      headers,
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  } catch {
    throw new ApiError('Could not reach the ZT Pilot server. Is it still running?', 0);
  }
  if (response.status === 204) return undefined as T;
  const body = (await response.json().catch(() => undefined)) as { error?: string; confirm?: ConfirmRequest; detail?: { command: string; output: string } } | undefined;
  if (!response.ok) throw new ApiError(body?.error ?? `The server answered ${response.status}.`, response.status, body?.confirm, body?.detail);
  return body as T;
}

const q = encodeURIComponent;
const g = (id: string) => `/api/git/repos/${q(id)}`;
const query = (params: Record<string, string | number | boolean | undefined>) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== '' && value !== false) search.set(key, value === true ? '1' : String(value));
  const text = search.toString();
  return text ? `?${text}` : '';
};

/** The Git calls. They exist only in the desktop app. */
const git = {
  info: () => request<GitInfo>('/api/git/info'),
  repos: () => request<LocalRepo[]>('/api/git/repos'),
  addRepo: (path: string) => request<LocalRepo>('/api/git/repos', { method: 'POST', body: { path } }),
  removeRepo: (id: string) => request<void>(g(id), { method: 'DELETE' }),
  link: (id: string, accountId: string | null) => request<LocalRepo>(`${g(id)}/link`, { method: 'PUT', body: { accountId } }),
  clone: (input: { url: string; parent: string; name?: string }) => request<LocalRepo>('/api/git/clone', { method: 'POST', body: input }),
  init: (input: { path: string; branch?: string }) => request<LocalRepo>('/api/git/init', { method: 'POST', body: input }),
  version: (id: string) => request<{ version: number }>(`${g(id)}/version`),
  status: (id: string) => request<GitStatus>(`${g(id)}/status`),
  log: (id: string, params: LogQuery = {}) => request<Commit[]>(`${g(id)}/log${query({ ...params })}`),
  commit: (id: string, sha: string) => request<CommitDetail>(`${g(id)}/commits/${q(sha)}`),
  diff: (id: string, params: { staged?: boolean; path?: string; untracked?: boolean } = {}) => request<Diff>(`${g(id)}/diff${query(params)}`),
  branches: (id: string) => request<Branch[]>(`${g(id)}/branches`),
  tags: (id: string) => request<Tag[]>(`${g(id)}/tags`),
  stashes: (id: string) => request<Stash[]>(`${g(id)}/stashes`),
  stashDiff: (id: string, index: number) => request<Diff>(`${g(id)}/stashes/${index}/diff`),
  remotes: (id: string) => request<Remote[]>(`${g(id)}/remotes`),
  reflog: (id: string) => request<ReflogEntry[]>(`${g(id)}/reflog`),
  blame: (id: string, path: string, ref?: string) => request<BlameLine[]>(`${g(id)}/blame${query({ path, ref })}`),
  submodules: (id: string) => request<Submodule[]>(`${g(id)}/submodules`),
  worktrees: (id: string) => request<Worktree[]>(`${g(id)}/worktrees`),
  identity: (id: string) => request<Identity>(`${g(id)}/identity`),
  config: (id: string) => request<GitConfig>(`${g(id)}/config`),
  lfs: (id: string) => request<LfsInfo>(`${g(id)}/lfs`),
  operations: (id: string) => request<Operation[]>(`${g(id)}/operations`),
  runs: (id: string) => request<Record<string, RunOnCommit[]>>(`${g(id)}/runs`),
  pushPreview: (id: string, params: { remote?: string; branch?: string } = {}) => request<PushPreview>(`${g(id)}/push-preview${query(params)}`),
  snapshots: (id: string) => request<UndoSnapshot[]>(`${g(id)}/snapshots`),
  trash: (id: string) => request<TrashBatch[]>(`${g(id)}/trash`),
  conflict: (id: string, path: string) => request<ConflictVersions>(`${g(id)}/conflict${query({ path })}`),
  rebasePlan: (id: string, onto: string) => request<Commit[]>(`${g(id)}/rebase-plan${query({ onto })}`),
  act: (id: string, action: GitAction) => request<{ ok: true; version: number; result: unknown }>(`${g(id)}/do`, { method: 'POST', body: action }),
};

export const api = {
  state: () => request<AppState>('/api/state'),
  addAccount: (input: { provider: ProviderKind; token: string; baseUrl?: string }) => request<AccountInfo>('/api/accounts', { method: 'POST', body: input }),
  removeAccount: (id: string) => request<void>(`/api/accounts/${q(id)}`, { method: 'DELETE' }),
  repos: (accountId: string, refresh = false) => request<RepoInfo[]>(`/api/accounts/${q(accountId)}/repos${refresh ? '?refresh=1' : ''}`),
  setWatched: (accountId: string, repoIds: string[], watched: boolean) => request<void>('/api/watched', { method: 'PUT', body: { accountId, repoIds, watched } }),
  activity: (refresh = false) => request<Activity>(`/api/activity${refresh ? '?refresh=1' : ''}`),
  pulls: (refresh = false) => request<PullRequests>(`/api/pulls${refresh ? '?refresh=1' : ''}`),
  /** The branches of a watched repository: only the default branch unless `all`. */
  branches: (account: string, repo: string, options: { all?: boolean; refresh?: boolean } = {}) => request<RepoBranches>(`/api/branches${query({ account, repo, all: options.all, refresh: options.refresh })}`),
  run: (account: string, repo: string, run: string) => request<RunDetail>(`/api/run?account=${q(account)}&repo=${q(repo)}&run=${q(run)}`),
  startSignIn: () => request<SignInFlow>('/api/auth/github/start', { method: 'POST', body: {} }),
  checkSignIn: (id: string) => request<SignInResult>(`/api/auth/github/${q(id)}`),
  saveGithubClientId: (clientId: string) => request<void>('/api/settings/github-client-id', { method: 'PUT', body: { clientId } }),
  git,
};

export type Api = typeof api;
export const messageOf = (error: unknown) => (error instanceof Error ? error.message : 'Something went wrong.');
