import { randomBytes } from 'node:crypto';
import { existsSync, statSync, watch, type FSWatcher } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import type { GitInfo, LocalRepo, RepoLink, RunOnCommit } from '../../shared/git';
import type { Store } from '../store';
import { askpassEnv, httpsHost, installAskpass } from './askpass';
import { accountAuthHost, accountHost, displayUrl, parseRemote } from './link';
import { InvalidName } from './names';
import { defaultRemote, gitInfo } from './reads';
import { GitRepo, NotARepository, type CredentialProvider, type Credentials } from './repo';
import { runGit } from './run';

/** What the Git side needs from the rest of the app: the signed-in accounts and their runs. Tokens stay on this side of the line. */
export interface GitHost {
  accounts(): { id: string; provider: 'github' | 'gitlab'; baseUrl: string; login: string; token: string }[];
  /** The full names ("owner/name") of the repositories this account can see. */
  repoNames(accountId: string): Promise<string[]>;
  /** The recent runs of the repository with this full name on this account, newest first. */
  runsFor(accountId: string, fullName: string): Promise<{ id: string; repoId: string; workflow: string; status: string; url: string; sha: string }[]>;
}

export class UnknownRepo extends Error {}

interface Open {
  repo: GitRepo;
  stop?: () => void;
}

const WATCH_IDLE_MS = 60_000;
const DEBOUNCE_MS = 300;
const IGNORED_DIRS = new Set(['node_modules', '.next', 'dist', 'build', 'target', '.venv', '__pycache__']);
/** Files in .git whose change means the repository's state moved. */
const GIT_FILES = /^(HEAD|index|MERGE_HEAD|CHERRY_PICK_HEAD|REVERT_HEAD|REBASE_HEAD|ORIG_HEAD|FETCH_HEAD|packed-refs|refs\/|rebase-merge|rebase-apply|BISECT_LOG)/;

export class GitService {
  private readonly open = new Map<string, Open>();
  private readonly askpass: string;
  private infoCache?: Promise<GitInfo>;
  private watcher?: { id: string; close: () => void; timer: NodeJS.Timeout };

  constructor(
    private readonly store: Store,
    private readonly host: GitHost,
    home: string,
  ) {
    this.askpass = installAskpass(home);
  }

  info(): Promise<GitInfo> {
    this.infoCache ??= gitInfo();
    return this.infoCache;
  }

  // ----- the registry

  async list(): Promise<LocalRepo[]> {
    return Promise.all(this.store.localRepos.map((record) => this.describe(record.id)));
  }

  private async describe(id: string): Promise<LocalRepo> {
    const record = this.store.localRepos.find((r) => r.id === id)!;
    const base = { id, path: record.path, name: basename(record.path) };
    const empty: RepoLink = { accountId: null, fullName: null, host: null, remote: null, candidates: [] };
    try {
      const repo = await this.repo(id);
      return { ...base, link: await this.resolveLink(id, repo), missing: false };
    } catch {
      return { ...base, link: empty, missing: true };
    }
  }

  /** Adds a folder. It may be anywhere inside a working folder. The same repository is never added twice. */
  async add(path: unknown): Promise<LocalRepo> {
    if (typeof path !== 'string' || !path.trim()) throw new InvalidName('Choose a folder.');
    const probe = await GitRepo.open(resolve(path));
    const existing = this.store.localRepos.find((r) => r.path === probe.root);
    if (existing) return this.describe(existing.id);
    const id = `repo_${randomBytes(4).toString('hex')}`;
    this.store.addLocalRepo({ id, path: probe.root, addedAt: new Date().toISOString() });
    // Opened through repo() so it carries the sign-in provider like every other repository.
    await this.repo(id);
    return this.describe(id);
  }

  remove(id: string): void {
    if (!this.store.localRepos.some((r) => r.id === id)) throw new UnknownRepo('That repository is not in the list.');
    this.open.get(id)?.stop?.();
    this.open.delete(id);
    if (this.watcher?.id === id) this.stopWatching();
    this.store.removeLocalRepo(id);
  }

  /** The repository for an id from the list. Never a path from the page. */
  async repo(id: string): Promise<GitRepo> {
    const record = this.store.localRepos.find((r) => r.id === id);
    if (!record) throw new UnknownRepo('That repository is not in the list.');
    const cached = this.open.get(id);
    if (cached && existsSync(cached.repo.root)) return cached.repo;
    this.open.delete(id);
    const repo = await GitRepo.open(record.path, this.credentialsFor(id));
    this.open.set(id, { repo });
    return repo;
  }

  // ----- linking a folder to the account and repository it belongs to

  private accountsOnHost(host: string) {
    return this.host.accounts().filter((a) => accountHost(a) === host);
  }

  async resolveLink(id: string, repo: GitRepo): Promise<RepoLink> {
    const remoteName = await defaultRemote(repo, ((await repo.try(['symbolic-ref', '--short', '-q', 'HEAD'])) ?? '').trim() || null);
    const url = remoteName ? ((await repo.try(['remote', 'get-url', remoteName])) ?? '').trim() : '';
    const ref = url ? parseRemote(url) : null;
    const none: RepoLink = { accountId: null, fullName: null, host: null, remote: url ? displayUrl(url) : null, candidates: [] };
    if (!ref) return none;
    const candidates = this.accountsOnHost(ref.host);
    const link: RepoLink = { accountId: null, fullName: ref.fullName, host: ref.host, remote: displayUrl(url), candidates: candidates.map((c) => c.id) };
    const chosen = this.store.localRepos.find((r) => r.id === id)?.accountId;
    if (chosen && candidates.some((c) => c.id === chosen)) return { ...link, accountId: chosen };
    if (candidates.length === 1) return { ...link, accountId: candidates[0].id };
    if (candidates.length > 1) {
      // Several accounts use this host: keep the ones that can see the repository, and use it if only one can.
      const sees: string[] = [];
      for (const account of candidates) {
        const names = await this.host.repoNames(account.id).catch(() => []);
        if (names.some((n) => n.toLowerCase() === ref.fullName.toLowerCase())) sees.push(account.id);
      }
      if (sees.length === 1) return { ...link, accountId: sees[0], candidates: sees };
      if (sees.length > 1) return { ...link, candidates: sees };
    }
    return link;
  }

  async setLink(id: string, accountId: string | null): Promise<LocalRepo> {
    const repo = await this.repo(id);
    if (accountId !== null) {
      const link = await this.resolveLink(id, repo);
      const known = this.host.accounts().some((a) => a.id === accountId);
      if (!known) throw new InvalidName('That account is not signed in.');
      if (link.host && !link.candidates.includes(accountId) && !this.accountsOnHost(link.host).some((a) => a.id === accountId)) throw new InvalidName('That account is for a different site than this repository’s remote.');
    }
    this.store.updateLocalRepo(id, { accountId });
    return this.describe(id);
  }

  /** What a network command in this repository signs in with: the linked account's token, only for its own host. */
  private credentialsFor(id: string): CredentialProvider {
    return async (remoteUrl): Promise<Credentials | null> => {
      const authHost = httpsHost(remoteUrl);
      if (!authHost) return null;
      const repo = this.open.get(id)?.repo;
      const link = repo ? await this.resolveLink(id, repo) : null;
      const accounts = this.host.accounts().filter((a) => accountAuthHost(a) === authHost.toLowerCase());
      const account = accounts.find((a) => a.id === link?.accountId) ?? (accounts.length === 1 ? accounts[0] : undefined);
      if (!account) return null;
      const user = account.provider === 'github' ? 'x-access-token' : 'oauth2';
      return { env: askpassEnv(this.askpass, authHost.toLowerCase(), user, account.token), secrets: [account.token], via: `signed in as ${account.login}` };
    };
  }

  /** The runs of the linked repository, grouped by the commit they ran for. */
  async runsByCommit(id: string): Promise<Record<string, RunOnCommit[]>> {
    const repo = await this.repo(id);
    const link = await this.resolveLink(id, repo);
    if (!link.accountId || !link.fullName) return {};
    const runs = await this.host.runsFor(link.accountId, link.fullName).catch(() => []);
    const out: Record<string, RunOnCommit[]> = {};
    for (const run of runs) (out[run.sha] ??= []).push({ id: run.id, workflow: run.workflow, status: run.status, url: run.url, repoId: run.repoId, accountId: link.accountId });
    return out;
  }

  // ----- clone and init (there is no repository yet to queue them on)

  async clone(input: { url: unknown; parent: unknown; name?: string }): Promise<LocalRepo> {
    const { remoteUrl } = await import('./names');
    const url = remoteUrl(input.url);
    if (typeof input.parent !== 'string' || !existsSync(input.parent) || !statSync(input.parent).isDirectory()) throw new InvalidName('Choose a folder to clone into.');
    const ref = parseRemote(url);
    const name = (input.name?.trim() || (ref ? basename(ref.fullName) : basename(url.replace(/\.git$/, '')))).replace(/[\\/]/g, '');
    if (!name || name === '.' || name === '..' || name.startsWith('-')) throw new InvalidName('Give the folder a name.');
    const target = join(input.parent, name);
    if (existsSync(target)) throw new InvalidName(`There is already a folder called "${name}" there.`);
    const authHost = httpsHost(url);
    const accounts = authHost ? this.host.accounts().filter((a) => accountAuthHost(a) === authHost.toLowerCase()) : [];
    const account = accounts.length === 1 ? accounts[0] : undefined;
    const creds = account && authHost ? { env: askpassEnv(this.askpass, authHost.toLowerCase(), account.provider === 'github' ? 'x-access-token' : 'oauth2', account.token), secrets: [account.token] } : null;
    await runGit(input.parent, [...(creds ? ['-c', 'credential.helper='] : []), 'clone', '--', url, name], { timeoutMs: 30 * 60_000, ...(creds ? { env: creds.env, secrets: creds.secrets } : {}) });
    return this.add(target);
  }

  async init(input: { path: unknown; branch?: string }): Promise<LocalRepo> {
    if (typeof input.path !== 'string' || !existsSync(input.path) || !statSync(input.path).isDirectory()) throw new InvalidName('Choose a folder.');
    const { refName } = await import('./names');
    const branch = input.branch ? refName(input.branch, 'branch name') : 'main';
    await runGit(input.path, ['init', '-b', branch], { timeoutMs: 30_000 });
    return this.add(input.path);
  }

  // ----- noticing changes made outside the app

  /**
   * Watches the repository on screen. The page asks for its version every couple of seconds, and each ask keeps the
   * watch alive; a minute without one stops it, so an idle app holds no watchers. Only one repository is watched.
   */
  async touch(id: string): Promise<number> {
    const repo = await this.repo(id);
    if (this.watcher?.id === id) {
      clearTimeout(this.watcher.timer);
      this.watcher.timer = setTimeout(() => this.stopWatching(), WATCH_IDLE_MS);
      this.watcher.timer.unref();
    } else {
      this.stopWatching();
      this.startWatching(id, repo);
    }
    return repo.version;
  }

  private startWatching(id: string, repo: GitRepo): void {
    let debounce: NodeJS.Timeout | undefined;
    const changed = () => {
      clearTimeout(debounce);
      debounce = setTimeout(() => repo.changed(), DEBOUNCE_MS);
      debounce.unref();
    };
    const watchers: FSWatcher[] = [];
    try {
      // The working folder, without the heavy folders that are nearly always ignored; .git is handled below.
      watchers.push(
        watch(repo.root, { recursive: true }, (_event, name) => {
          if (!name) return changed();
          const parts = name.split(/[\\/]/);
          if (parts[0] === '.git') return;
          if (parts.some((p) => IGNORED_DIRS.has(p))) return;
          changed();
        }),
      );
      const gitDir = relative(repo.root, repo.gitDir);
      if (gitDir.startsWith('..') || gitDir === '') {
        watchers.push(watch(repo.gitDir, { recursive: true }, (_event, name) => name && GIT_FILES.test(String(name).replace(/\\/g, '/')) && changed()));
      }
    } catch {
      // Watching is a convenience: the page also refreshes after every action it takes.
    }
    for (const w of watchers) w.on('error', () => undefined);
    const timer = setTimeout(() => this.stopWatching(), WATCH_IDLE_MS);
    timer.unref();
    this.watcher = {
      id,
      timer,
      close: () => {
        clearTimeout(debounce);
        for (const w of watchers) w.close();
      },
    };
  }

  private stopWatching(): void {
    if (!this.watcher) return;
    clearTimeout(this.watcher.timer);
    this.watcher.close();
    this.watcher = undefined;
  }

  close(): void {
    this.stopWatching();
  }

  /** For tests: the id of the repository being watched. */
  get watching(): string | null {
    return this.watcher?.id ?? null;
  }
}

export { NotARepository };
