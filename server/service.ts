import { randomBytes } from 'node:crypto';
import type { AccountInfo, Activity, AppState, Problem, ProviderKind, RepoInfo, RunDetail, RunSummary, SignInFlow, SignInResult } from '../shared/types';
import { createGithubDeviceApi, OAuthError, type GithubDeviceApi } from './oauth';
import { createGithubProvider, GITHUB_API } from './providers/github';
import { createGitlabProvider, GITLAB_BASE } from './providers/gitlab';
import { ProviderError, type Credentials, type Provider, type RepoBase } from './providers/types';
import { GitService, type GitHost } from './git/service';
import { pomVersion } from './pom';
import { Store, type StoredAccount } from './store';

export class ServiceError extends Error {
  constructor(
    readonly status: 400 | 404,
    message: string,
  ) {
    super(message);
  }
}

export interface ServiceOptions {
  home: string;
  /** Replace the real providers (tests). */
  providers?: Record<ProviderKind, Provider>;
  now?: () => number;
  /** How long a run list is reused before the provider is asked again. */
  runsTtlMs?: number;
  reposTtlMs?: number;
  /** Replace GitHub's device flow (tests). */
  oauth?: GithubDeviceApi;
  /** The client ID of the GitHub OAuth app, when the server was started with one. It wins over a saved one. */
  githubClientId?: string;
  /** The client ID this build of the app was made with. A saved one wins over it. */
  defaultGithubClientId?: string;
}

interface PendingSignIn {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresAt: number;
  intervalSeconds: number;
  nextPollAt: number;
}

const SIGN_IN_SCOPE = 'repo';
const MAX_SIGN_INS = 5;
const CLIENT_ID = /^[A-Za-z0-9._-]{8,64}$/;

interface Entry {
  info: AccountInfo;
  credentials: Credentials;
  provider: Provider;
}

// One page of the newest runs, across every workflow of the repository: GitHub's largest page.
const RUNS_PER_REPO = 100;
const CONCURRENCY = 6;
// Runs share commits, so the newest of these many distinct commits per repository are looked up for a version.
const VERSION_COMMITS = 50;
const VERSION_BATCH = 5;
const VERSIONS_KEPT = 5000;

const ACCOUNT_LEVEL: Problem['code'][] = ['unauthorized', 'rate-limited', 'forbidden', 'network'];

/** An API root that is safe to send a token to: https, or plain http only on this machine. */
export function cleanBaseUrl(kind: ProviderKind, input: string | undefined): string {
  const fallback = kind === 'github' ? GITHUB_API : GITLAB_BASE;
  const text = (input ?? '').trim();
  if (!text) return fallback;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new ServiceError(400, `"${text}" is not a web address.`);
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new ServiceError(400, 'Use an https:// address, so the token is not sent in the clear.');
  if (url.username || url.password) throw new ServiceError(400, 'Leave the user name and password out of the address.');
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
}

export class Service {
  private readonly store: Store;
  private readonly now: () => number;
  private readonly real: Record<ProviderKind, Provider>;
  private runsCache = new Map<string, { at: number; runs: RunSummary[] }>();
  /** What pom.xml said at a commit. A commit never changes, so an answer is kept for good; one that failed to arrive is not kept. */
  private versions = new Map<string, { hasPom: boolean; version: string | null }>();
  private reposCache = new Map<string, { at: number; repos: RepoBase[] }>();
  private readonly runsTtl: number;
  private readonly reposTtl: number;
  private readonly device: GithubDeviceApi;
  private readonly signIns = new Map<string, PendingSignIn>();

  constructor(private readonly options: ServiceOptions) {
    this.store = new Store(options.home);
    this.now = options.now ?? Date.now;
    this.real = options.providers ?? { github: createGithubProvider(), gitlab: createGitlabProvider() };
    this.runsTtl = options.runsTtlMs ?? 20_000;
    this.reposTtl = options.reposTtlMs ?? 60_000;
    this.device = options.oauth ?? createGithubDeviceApi();
  }

  // ----- the Git side

  /** What the Git side may ask of this service. Tokens cross here and go no further than the one command that needs them. */
  private gitHost(): GitHost {
    return {
      accounts: () => this.store.accounts.map((a) => ({ id: a.id, provider: a.provider, baseUrl: a.baseUrl, login: a.login, token: a.token })),
      repoNames: async (accountId) => (await this.repos(accountId)).map((r) => r.fullName),
      runsFor: async (accountId, fullName) => {
        const repo = (await this.repos(accountId)).find((r) => r.fullName.toLowerCase() === fullName.toLowerCase());
        if (!repo) return [];
        const runs = await this.runsOf(this.entry(accountId), { repoId: repo.id, fullName: repo.fullName, defaultBranch: repo.defaultBranch }, false);
        return runs.map((r) => ({ id: r.id, repoId: r.repoId, workflow: r.workflow, status: r.status, url: r.url, sha: r.sha }));
      },
    };
  }

  createGit(): GitService {
    return new GitService(this.store, this.gitHost(), this.options.home);
  }

  // ----- accounts

  private entries(): Entry[] {
    return this.store.accounts.map((a) => ({
      info: this.info(a),
      credentials: { baseUrl: a.baseUrl, token: a.token },
      provider: this.real[a.provider],
    }));
  }

  private info(a: StoredAccount): AccountInfo {
    const { token: _token, ...rest } = a;
    return rest;
  }

  private entry(accountId: string): Entry {
    const found = this.entries().find((e) => e.info.id === accountId);
    if (!found) throw new ServiceError(404, 'There is no such account.');
    return found;
  }

  async state(git = false): Promise<AppState> {
    return { git, accounts: this.entries().map((e) => e.info), watched: this.watchedList().length, oauth: { github: this.githubClient() } };
  }

  async addAccount(input: { provider: ProviderKind; token: string; baseUrl?: string }): Promise<AccountInfo> {
    const token = input.token.trim();
    if (!token || /\s/.test(token)) throw new ServiceError(400, 'Paste the token with no spaces in it.');
    const baseUrl = cleanBaseUrl(input.provider, input.baseUrl);
    const provider = this.real[input.provider];
    let who;
    try {
      who = await provider.verify({ baseUrl, token });
    } catch (error) {
      if (error instanceof ProviderError) throw new ServiceError(400, error.code === 'unauthorized' ? 'The provider did not accept that token.' : error.message);
      throw error;
    }
    const existing = this.store.accounts.find((a) => a.provider === input.provider && a.baseUrl === baseUrl && a.login === who.login);
    const stored: StoredAccount = {
      id: existing?.id ?? `acc_${randomBytes(4).toString('hex')}`,
      provider: input.provider,
      baseUrl,
      login: who.login,
      name: who.name,
      avatarUrl: who.avatarUrl,
      scopes: who.scopes,
      token,
      addedAt: existing?.addedAt ?? new Date(this.now()).toISOString(),
    };
    this.store.upsertAccount(stored);
    this.forget(stored.id);
    return this.info(stored);
  }

  // ----- signing in with GitHub (device flow)

  private githubClientId(): string | undefined {
    return this.options.githubClientId || this.store.settings.githubClientId || this.options.defaultGithubClientId || undefined;
  }

  private githubClient(): { configured: boolean; source: 'env' | 'saved' | 'built-in' | null } {
    if (this.options.githubClientId) return { configured: true, source: 'env' };
    if (this.store.settings.githubClientId) return { configured: true, source: 'saved' };
    if (this.options.defaultGithubClientId) return { configured: true, source: 'built-in' };
    return { configured: false, source: null };
  }

  async setGithubClientId(input: string): Promise<void> {
    if (this.options.githubClientId) throw new ServiceError(400, 'The server was started with a client ID, so it cannot be changed here.');
    const id = input.trim();
    if (id && !CLIENT_ID.test(id)) throw new ServiceError(400, 'That does not look like a client ID. Copy it from the OAuth app on GitHub; it has no spaces.');
    this.store.setSettings({ ...this.store.settings, githubClientId: id || undefined });
  }

  async startGithubSignIn(): Promise<SignInFlow> {
    const clientId = this.githubClientId();
    if (!clientId) throw new ServiceError(400, 'Add the client ID of a GitHub OAuth app first.');
    const now = this.now();
    for (const [id, flow] of this.signIns) if (flow.expiresAt <= now) this.signIns.delete(id);
    while (this.signIns.size >= MAX_SIGN_INS) this.signIns.delete(this.signIns.keys().next().value as string);
    let code;
    try {
      code = await this.device.start(clientId, SIGN_IN_SCOPE);
    } catch (error) {
      if (error instanceof OAuthError) throw new ServiceError(400, error.message);
      throw error;
    }
    const id = randomBytes(8).toString('hex');
    this.signIns.set(id, {
      deviceCode: code.deviceCode,
      userCode: code.userCode,
      verificationUri: code.verificationUri,
      expiresAt: now + code.expiresIn * 1000,
      intervalSeconds: code.interval,
      nextPollAt: now + code.interval * 1000,
    });
    return { id, userCode: code.userCode, verificationUri: code.verificationUri, expiresAt: new Date(now + code.expiresIn * 1000).toISOString() };
  }

  /** Called by the page every few seconds. GitHub is asked no more often than it allows. */
  async checkGithubSignIn(id: string): Promise<SignInResult> {
    const flow = this.signIns.get(id);
    if (!flow) throw new ServiceError(404, 'That sign-in is no longer running. Start again.');
    const now = this.now();
    if (now >= flow.expiresAt) {
      this.signIns.delete(id);
      return { status: 'expired' };
    }
    if (now < flow.nextPollAt) return { status: 'pending' };
    flow.nextPollAt = now + flow.intervalSeconds * 1000;
    const answer = await this.device.poll(this.githubClientId() ?? '', flow.deviceCode);
    if (answer.status === 'pending') {
      if (answer.interval) {
        flow.intervalSeconds = answer.interval;
        flow.nextPollAt = this.now() + answer.interval * 1000;
      }
      return { status: 'pending' };
    }
    this.signIns.delete(id);
    if (answer.status === 'granted') {
      try {
        return { status: 'done', account: await this.addAccount({ provider: 'github', token: answer.token }) };
      } catch (error) {
        return { status: 'error', message: error instanceof ServiceError ? error.message : 'GitHub approved the sign-in but the account could not be added.' };
      }
    }
    return answer;
  }

  removeAccount(id: string): void {
    if (!this.store.accounts.some((a) => a.id === id)) throw new ServiceError(404, 'There is no such account.');
    this.store.removeAccount(id);
    this.forget(id);
  }

  private forget(accountId: string): void {
    for (const key of [...this.runsCache.keys()]) if (key.startsWith(`${accountId}\u0000`)) this.runsCache.delete(key);
    this.reposCache.delete(accountId);
  }

  // ----- repositories

  private watchedList(): { accountId: string; repoId: string; fullName: string; defaultBranch?: string }[] {
    const ids = new Set(this.entries().map((e) => e.info.id));
    return this.store.watched.filter((w) => ids.has(w.accountId));
  }

  async repos(accountId: string, refresh = false): Promise<RepoInfo[]> {
    const entry = this.entry(accountId);
    const cached = this.reposCache.get(accountId);
    let repos: RepoBase[];
    if (cached && !refresh && this.now() - cached.at < this.reposTtl) repos = cached.repos;
    else {
      repos = await this.call(() => entry.provider.listRepos(entry.credentials));
      this.reposCache.set(accountId, { at: this.now(), repos });
    }
    const watched = new Set(this.watchedList().filter((w) => w.accountId === accountId).map((w) => w.repoId));
    return repos.map((r) => ({ ...r, accountId, watched: watched.has(r.id) }));
  }

  async setWatched(accountId: string, repoIds: string[], watched: boolean): Promise<void> {
    this.entry(accountId);
    const known = new Map((await this.repos(accountId)).map((r) => [r.id, r]));
    const repos = repoIds.map((repoId) => {
      const repo = known.get(repoId);
      if (!repo) throw new ServiceError(400, `This account has no repository "${repoId}".`);
      return { repoId, fullName: repo.fullName, defaultBranch: repo.defaultBranch };
    });
    this.store.setWatched(accountId, repos, watched);
    for (const r of repos) this.runsCache.delete(`${accountId}\u0000${r.repoId}`);
  }

  // ----- runs

  private async call<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      if (error instanceof ProviderError) throw new ServiceError(400, error.message);
      throw error;
    }
  }

  private async runsOf(entry: Entry, repo: { repoId: string; fullName: string; defaultBranch?: string }, refresh: boolean): Promise<RunSummary[]> {
    const key = `${entry.info.id}\u0000${repo.repoId}`;
    const cached = this.runsCache.get(key);
    if (cached && !refresh && this.now() - cached.at < this.runsTtl) return cached.runs;
    const ref = { id: repo.repoId, fullName: repo.fullName };
    const runs = await entry.provider.listRuns(entry.credentials, ref, RUNS_PER_REPO);
    await this.learnVersions(entry, ref, runs.map((r) => r.sha));
    const tagged = runs.map((r) => ({ ...r, accountId: entry.info.id, defaultBranch: repo.defaultBranch ?? 'main', version: this.versionOf(entry, ref, r.sha) }));
    this.runsCache.set(key, { at: this.now(), runs: tagged });
    return tagged;
  }

  private versionKey(entry: Entry, repo: { id: string }, sha: string) {
    return `${entry.info.id}\u0000${repo.id}\u0000${sha}`;
  }

  private versionOf(entry: Entry, repo: { id: string }, sha: string): string | null {
    return this.versions.get(this.versionKey(entry, repo, sha))?.version ?? null;
  }

  /** Reads pom.xml at one commit. Returns false when the provider could not be asked, so the caller can stop and try again later. */
  private async learnVersion(entry: Entry, repo: { id: string; fullName: string }, sha: string): Promise<boolean> {
    const key = this.versionKey(entry, repo, sha);
    if (this.versions.has(key)) return true;
    try {
      const xml = await entry.provider.fileAt(entry.credentials, repo, sha, 'pom.xml');
      if (this.versions.size >= VERSIONS_KEPT) this.versions.delete(this.versions.keys().next().value!);
      this.versions.set(key, { hasPom: xml !== null, version: xml === null ? null : pomVersion(xml) });
      return true;
    } catch {
      // A version is a nicety: a rate limit or a timeout here must not hide the runs.
      return false;
    }
  }

  /**
   * Looks up the version for the newest commits of a repository. The newest one is asked alone first: when it has no
   * pom.xml this is not a Maven project, and the older ones are not worth a request each.
   */
  private async learnVersions(entry: Entry, repo: { id: string; fullName: string }, shas: string[]): Promise<void> {
    const distinct = [...new Set(shas.filter(Boolean))].slice(0, VERSION_COMMITS);
    if (distinct.length === 0 || !(await this.learnVersion(entry, repo, distinct[0]))) return;
    if (!this.versions.get(this.versionKey(entry, repo, distinct[0]))!.hasPom) return;
    const rest = distinct.slice(1);
    for (let i = 0; i < rest.length; i += VERSION_BATCH) {
      const answers = await Promise.all(rest.slice(i, i + VERSION_BATCH).map((sha) => this.learnVersion(entry, repo, sha)));
      if (answers.includes(false)) return;
    }
  }

  async activity(refresh = false): Promise<Activity> {
    const entries = new Map(this.entries().map((e) => [e.info.id, e]));
    const watched = this.watchedList();
    const problems: Problem[] = [];
    const runs: RunSummary[] = [];
    const broken = new Set<string>();

    const queue = [...watched];
    const worker = async () => {
      for (let job = queue.shift(); job; job = queue.shift()) {
        const entry = entries.get(job.accountId)!;
        if (broken.has(job.accountId)) continue;
        try {
          runs.push(...(await this.runsOf(entry, job, refresh)));
        } catch (error) {
          const e = error instanceof ProviderError ? error : new ProviderError('network', (error as Error).message);
          const wholeAccount = ACCOUNT_LEVEL.includes(e.code);
          if (wholeAccount) broken.add(job.accountId);
          if (!problems.some((p) => p.accountId === job.accountId && p.code === e.code && (wholeAccount || p.repoName === job.fullName))) {
            problems.push({ accountId: job.accountId, repoName: wholeAccount ? '' : job.fullName, code: e.code, message: e.message });
          }
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));

    runs.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    return { runs, problems, fetchedAt: new Date(this.now()).toISOString(), watched: watched.length };
  }

  async run(accountId: string, repoId: string, runId: string): Promise<RunDetail> {
    const entry = this.entry(accountId);
    const watched = this.watchedList().find((w) => w.accountId === accountId && w.repoId === repoId);
    const fullName = watched?.fullName ?? repoId;
    const ref = { id: repoId, fullName };
    const detail = await this.call(() => entry.provider.getRun(entry.credentials, ref, runId));
    if (detail.sha) await this.learnVersion(entry, ref, detail.sha);
    return { ...detail, accountId, defaultBranch: watched?.defaultBranch ?? 'main', version: this.versionOf(entry, ref, detail.sha) };
  }
}
