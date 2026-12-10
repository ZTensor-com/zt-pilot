import { randomBytes } from 'node:crypto';
import { firstFailure } from '../shared/failure';
import type { AccountInfo, Activity, BranchInfo, Failure, PullRequest, PullRequests, AppState, Problem, ProviderKind, RepoBranches, RepoInfo, RunDetail, RunSummary, SignInFlow, SignInResult } from '../shared/types';
import { createGithubDeviceApi, OAuthError, type GithubDeviceApi } from './oauth';
import { createGithubProvider, GITHUB_API } from './providers/github';
import { createGitlabProvider, GITLAB_BASE } from './providers/gitlab';
import { ValidatorCache } from './providers/http';
import { ProviderError, type BranchBase, type CommitBrief, type Credentials, type Provider, type RepoBase, type RunBase } from './providers/types';
import { GitService, type GitHost } from './git/service';
import { SOURCES, versionFrom } from './manifest';
import { Store, type StoredAccount } from './store';

/** Runs `fn` on the items a few at a time, in order. */
async function inBatches<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
  return out;
}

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
const PULLS_PER_REPO = 20;
const CONCURRENCY = 6;
// Runs share commits, so the newest of these many distinct commits per repository are looked up for a version.
const VERSION_COMMITS = 50;
const VERSION_BATCH = 5;
const VERSIONS_KEPT = 5000;
/** How many failed runs have their job list read in one pass over the activity, and how many reasons are kept. */
const FAILURES_PER_PASS = 12;
const FAILURES_KEPT = 2000;
const FAILURE_BATCH = 4;
/** A failed run whose jobs showed no failure is asked about again after this long, in case the provider had not finished writing them. */
const NO_REASON_MS = 5 * 60_000;
/** How long a repository with no version file is left alone before its newest commit is looked at again. */
const NO_SOURCE_MS = 60 * 60_000;

/** The most branches of one repository that are listed, the default branch among them. */
const BRANCHES_PER_REPO = 100;
const BRANCH_BATCH = 5;
const COMMITS_KEPT = 5000;
const COMPARES_KEPT = 5000;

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
  private pullsCache = new Map<string, { at: number; pulls: PullRequest[] }>();
  /** What pom.xml said at a commit. A commit never changes, so an answer is kept for good; one that failed to arrive is not kept. */
  /** What each commit's version file said. `source` is the first version file the commit has, or null when it has none. */
  private versions = new Map<string, { source: string | null; version: string | null }>();
  /** Which file gives each repository its version, so older commits are asked for that one file, not all of them. */
  private sources = new Map<string, { source: string | null; at: number }>();
  /** Why a finished run failed, by run and attempt. A finished run does not change, so a reason is kept; "no reason found" is kept only for a while. */
  private failures = new Map<string, { failure: Failure | null; at: number }>();
  private failureBudget = 0;
  private reposCache = new Map<string, { at: number; repos: RepoBase[] }>();
  /** What a commit said (author, subject, time). A commit never changes, so an answer is kept for good. */
  private commits = new Map<string, CommitBrief>();
  /** How far one commit is ahead of and behind another. Also fixed by the two commits. */
  private compares = new Map<string, { ahead: number; behind: number }>();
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
      credentials: { baseUrl: a.baseUrl, token: a.token, cache: this.validatorsOf(a.id) },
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

  /** One cache of unchanged-answer tags for each account, kept between calls and dropped with the account or its token. */
  private validators = new Map<string, ValidatorCache>();
  private validatorsOf(accountId: string): ValidatorCache {
    let cache = this.validators.get(accountId);
    if (!cache) this.validators.set(accountId, (cache = new ValidatorCache()));
    return cache;
  }

  private forget(accountId: string): void {
    this.validators.delete(accountId);
    for (const key of [...this.failures.keys()]) if (key.startsWith(`${accountId}\u0000`)) this.failures.delete(key);
    for (const key of [...this.sources.keys()]) if (key.startsWith(`${accountId}\u0000`)) this.sources.delete(key);
    for (const key of [...this.versions.keys()]) if (key.startsWith(`${accountId}\u0000`)) this.versions.delete(key);
    for (const key of [...this.runsCache.keys()]) if (key.startsWith(`${accountId}\u0000`)) this.runsCache.delete(key);
    for (const key of [...this.pullsCache.keys()]) if (key.startsWith(`${accountId}\u0000`)) this.pullsCache.delete(key);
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
    for (const r of repos) {
      this.runsCache.delete(`${accountId}\u0000${r.repoId}`);
      this.pullsCache.delete(`${accountId}\u0000${r.repoId}`);
    }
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
    await this.learnFailures(entry, ref, runs);
    const tagged = runs.map((r) => {
      const failure = this.failureOf(entry, ref, r);
      return { ...r, accountId: entry.info.id, defaultBranch: repo.defaultBranch ?? 'main', version: this.versionOf(entry, ref, r.sha), ...(failure ? { failure } : {}) };
    });
    this.runsCache.set(key, { at: this.now(), runs: tagged });
    return tagged;
  }

  private versionKey(entry: Entry, repo: { id: string }, sha: string) {
    return `${entry.info.id}\u0000${repo.id}\u0000${sha}`;
  }

  private versionOf(entry: Entry, repo: { id: string }, sha: string): string | null {
    return this.versions.get(this.versionKey(entry, repo, sha))?.version ?? null;
  }

  /**
   * Reads the version at one commit. Returns false when the provider could not be asked, so the caller can stop and try
   * again later. With `thorough` every version file is tried (the known one first); without it only the file that is
   * known to give this repository its version, which is one request instead of several.
   */
  private async learnVersion(entry: Entry, repo: { id: string; fullName: string }, sha: string, thorough = true): Promise<boolean> {
    const key = this.versionKey(entry, repo, sha);
    if (this.versions.has(key)) return true;
    const known = this.sources.get(this.repoKey(entry, repo))?.source ?? null;
    const files: readonly string[] = known ? (thorough ? [known, ...SOURCES.filter((f) => f !== known)] : [known]) : SOURCES;
    let source: string | null = null;
    let version: string | null = null;
    /** Reads each file in turn and stops at the first that says a version. A file that exists but says none is still the source. */
    const tryFiles = async (list: readonly string[]) => {
      for (const file of list) {
        const text = await entry.provider.fileAt(entry.credentials, repo, sha, file);
        if (text === null) continue;
        source ??= file;
        version = versionFrom(file, text);
        if (version) {
          source = file;
          return;
        }
      }
    };
    try {
      await tryFiles(files);
      // Nothing at the top: the project may live in a folder. One request lists the whole tree to find where.
      if (source === null && thorough && known === null) await tryFiles(await entry.provider.findVersionFiles(entry.credentials, repo, sha));
    } catch {
      // A version is a nicety: a rate limit or a timeout here must not hide the runs.
      return false;
    }
    if (this.versions.size >= VERSIONS_KEPT) this.versions.delete(this.versions.keys().next().value!);
    this.versions.set(key, { source, version });
    return true;
  }

  private repoKey(entry: Entry, repo: { id: string }) {
    return `${entry.info.id}\u0000${repo.id}`;
  }

  /**
   * Looks up the version for the newest commits of a repository. The newest one is asked alone first, with every version
   * file: when it has none, this repository has no version to show, the older commits are not worth a request each, and
   * the newest is not looked at again for a while. When it has one, the older ones are asked for that file only.
   */
  private async learnVersions(entry: Entry, repo: { id: string; fullName: string }, shas: string[]): Promise<void> {
    const distinct = [...new Set(shas.filter(Boolean))].slice(0, VERSION_COMMITS);
    if (distinct.length === 0) return;
    const rk = this.repoKey(entry, repo);
    const known = this.sources.get(rk);
    if (known && known.source === null && this.now() - known.at < NO_SOURCE_MS && !this.versions.has(this.versionKey(entry, repo, distinct[0]))) return;
    if (!(await this.learnVersion(entry, repo, distinct[0]))) return;
    const newest = this.versions.get(this.versionKey(entry, repo, distinct[0]))!;
    this.sources.set(rk, { source: newest.source, at: this.now() });
    if (newest.source === null) return;
    const rest = distinct.slice(1);
    for (let i = 0; i < rest.length; i += VERSION_BATCH) {
      const answers = await Promise.all(rest.slice(i, i + VERSION_BATCH).map((sha) => this.learnVersion(entry, repo, sha, false)));
      if (answers.includes(false)) return;
    }
  }

  private failureKey(entry: Entry, repo: { id: string }, run: { id: string; attempt: number }) {
    return `${entry.info.id}\u0000${repo.id}\u0000${run.id}\u0000${run.attempt}`;
  }

  private failureOf(entry: Entry, repo: { id: string }, run: RunBase): Failure | undefined {
    return run.status === 'failed' ? (this.failures.get(this.failureKey(entry, repo, run))?.failure ?? undefined) : undefined;
  }

  /**
   * Reads the jobs of the newest failed run of each workflow, to say where it failed. Older failures are not asked about
   * (each is a request), and one pass asks about only so many, so a burst of failures cannot use up the rate limit.
   */
  private async learnFailures(entry: Entry, repo: { id: string; fullName: string }, runs: RunBase[]): Promise<void> {
    const newest = new Map<string, RunBase>();
    for (const r of [...runs].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))) {
      if (r.status === 'failed' && !newest.has(r.workflow)) newest.set(r.workflow, r);
    }
    const wanted: RunBase[] = [];
    for (const r of newest.values()) {
      const known = this.failures.get(this.failureKey(entry, repo, r));
      if (known && (known.failure || this.now() - known.at < NO_REASON_MS)) continue;
      if (this.failureBudget <= 0) break;
      this.failureBudget--;
      wanted.push(r);
    }
    for (let i = 0; i < wanted.length; i += FAILURE_BATCH) {
      await Promise.all(
        wanted.slice(i, i + FAILURE_BATCH).map(async (r) => {
          try {
            const detail = await entry.provider.getRun(entry.credentials, repo, r.id);
            const failure = firstFailure(detail.jobs);
            if (this.failures.size >= FAILURES_KEPT) this.failures.delete(this.failures.keys().next().value!);
            this.failures.set(this.failureKey(entry, repo, r), { failure, at: this.now() });
          } catch {
            // The reason is a nicety: a rate limit or a timeout here must not hide the run, and the next pass tries again.
          }
        }),
      );
    }
  }

  /**
   * Asks for something from every watched repository, a few at a time. A repository that fails becomes a problem and the
   * rest still come back; an error that is the whole account's (a bad token) stops the other repositories of that account.
   */
  private async overWatched<T>(fetchOne: (entry: Entry, job: { accountId: string; repoId: string; fullName: string; defaultBranch?: string }) => Promise<T[]>): Promise<{ items: T[]; problems: Problem[]; watched: number }> {
    const entries = new Map(this.entries().map((e) => [e.info.id, e]));
    const watched = this.watchedList();
    const problems: Problem[] = [];
    const items: T[] = [];
    const broken = new Set<string>();

    const queue = [...watched];
    const worker = async () => {
      for (let job = queue.shift(); job; job = queue.shift()) {
        const entry = entries.get(job.accountId)!;
        if (broken.has(job.accountId)) continue;
        try {
          items.push(...(await fetchOne(entry, job)));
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
    return { items, problems, watched: watched.length };
  }

  async activity(refresh = false): Promise<Activity> {
    this.failureBudget = FAILURES_PER_PASS;
    const { items, problems, watched } = await this.overWatched((entry, job) => this.runsOf(entry, job, refresh));
    items.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    return { runs: items, problems, fetchedAt: new Date(this.now()).toISOString(), watched };
  }

  private async pullsOf(entry: Entry, job: { repoId: string; fullName: string }, refresh: boolean): Promise<PullRequest[]> {
    const key = `${entry.info.id}\u0000${job.repoId}`;
    const cached = this.pullsCache.get(key);
    if (cached && !refresh && this.now() - cached.at < this.reposTtl) return cached.pulls;
    const pulls = (await entry.provider.listPullRequests(entry.credentials, { id: job.repoId, fullName: job.fullName }, PULLS_PER_REPO)).map((p) => ({ ...p, accountId: entry.info.id }));
    this.pullsCache.set(key, { at: this.now(), pulls });
    return pulls;
  }

  /** The open pull requests of every watched repository, the most recently touched first. */
  async pullRequests(refresh = false): Promise<PullRequests> {
    const { items, problems, watched } = await this.overWatched((entry, job) => this.pullsOf(entry, job, refresh));
    items.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    return { pulls: items, problems, fetchedAt: new Date(this.now()).toISOString(), watched };
  }

  /**
   * The branches of one watched repository, each with what a person asks of it: its version, its newest commit, its newest
   * run, its open pull request, and how far it is from the default branch. With `all` false only the default branch is
   * looked at, which is one request, so a page of many repositories can show each at once. A detail that cannot be read
   * is left null and never fails the list.
   */
  async branches(accountId: string, repoId: string, options: { all: boolean; refresh?: boolean }): Promise<RepoBranches> {
    const entry = this.entry(accountId);
    const job = this.watchedList().find((w) => w.accountId === accountId && w.repoId === repoId);
    if (!job) throw new ServiceError(404, 'This repository is not watched.');
    const refresh = options.refresh === true;
    const ref = { id: repoId, fullName: job.fullName };
    const defaultName = job.defaultBranch ?? 'main';

    let list: BranchBase[];
    let truncated = false;
    if (options.all) {
      const fetched = await this.call(() => entry.provider.listBranches(entry.credentials, ref, BRANCHES_PER_REPO + 1));
      // The default branch is always shown, even when the provider's list was cut before it.
      const main = fetched.find((b) => b.name === defaultName) ?? (await this.call(() => entry.provider.getBranch(entry.credentials, ref, defaultName)));
      const others = fetched.filter((b) => b.name !== defaultName);
      const room = BRANCHES_PER_REPO - (main ? 1 : 0);
      truncated = others.length > room;
      list = [...(main ? [main] : []), ...others.slice(0, room)];
    } else {
      const main = await this.call(() => entry.provider.getBranch(entry.credentials, ref, defaultName));
      list = main ? [main] : [];
    }
    const defaultSha = list.find((b) => b.name === defaultName)?.sha;

    // Runs and pull requests are extras taken from what the activity already reads; a repository that cannot give them still lists.
    const runs = await this.runsOf(entry, { repoId, fullName: job.fullName, defaultBranch: defaultName }, refresh).catch((): RunSummary[] => []);
    // Pull requests are only wanted beside the other branches: the default branch has none, and each pull request costs requests.
    const pulls = options.all ? await this.pullsOf(entry, job, refresh).catch((): PullRequest[] => []) : [];

    // The default branch is read with every version file; the others only with the file that gave its version.
    if (defaultSha) await this.learnVersions(entry, ref, [defaultSha]);
    if (this.sources.get(this.repoKey(entry, ref))?.source) {
      const rest = [...new Set(list.map((b) => b.sha).filter((sha) => sha && sha !== defaultSha))];
      for (let i = 0; i < rest.length; i += BRANCH_BATCH) {
        const answers = await Promise.all(rest.slice(i, i + BRANCH_BATCH).map((sha) => this.learnVersion(entry, ref, sha, false)));
        if (answers.includes(false)) break;
      }
    }

    const commitOf = async (b: BranchBase): Promise<CommitBrief | null> => {
      if (b.commit) return b.commit;
      const key = `${entry.info.id}\u0000${repoId}\u0000${b.sha}`;
      const kept = this.commits.get(key);
      if (kept) return kept;
      try {
        const found = await entry.provider.getCommit(entry.credentials, ref, b.sha);
        if (found) {
          if (this.commits.size >= COMMITS_KEPT) this.commits.delete(this.commits.keys().next().value!);
          this.commits.set(key, found);
        }
        return found;
      } catch {
        return null;
      }
    };
    const distanceOf = async (b: BranchBase): Promise<{ ahead: number; behind: number } | null> => {
      if (b.name === defaultName || !defaultSha || !b.sha) return null;
      if (b.sha === defaultSha) return { ahead: 0, behind: 0 };
      const key = `${entry.info.id}\u0000${repoId}\u0000${defaultSha}\u0000${b.sha}`;
      const kept = this.compares.get(key);
      if (kept) return kept;
      try {
        const found = await entry.provider.compare(entry.credentials, ref, defaultSha, b.sha);
        if (found) {
          if (this.compares.size >= COMPARES_KEPT) this.compares.delete(this.compares.keys().next().value!);
          this.compares.set(key, found);
        }
        return found;
      } catch {
        return null;
      }
    };

    const branches = await inBatches(list, BRANCH_BATCH, async (b): Promise<BranchInfo> => {
      const [commit, distance] = await Promise.all([commitOf(b), distanceOf(b)]);
      const run = runs.filter((r) => r.branch === b.name).sort((x, y) => Date.parse(y.createdAt) - Date.parse(x.createdAt))[0];
      const pr = pulls.filter((p) => p.branch === b.name).sort((x, y) => Date.parse(y.updatedAt) - Date.parse(x.updatedAt))[0];
      return {
        name: b.name,
        sha: b.sha,
        isDefault: b.name === defaultName,
        protected: b.protected,
        committedAt: commit?.committedAt ?? null,
        author: commit?.author ?? null,
        subject: commit?.subject ?? null,
        version: b.sha ? this.versionOf(entry, ref, b.sha) : null,
        ahead: distance?.ahead ?? null,
        behind: distance?.behind ?? null,
        run: run ? { id: run.id, workflow: run.workflow, status: run.status, createdAt: run.createdAt, url: run.url } : null,
        pull: pr ? { number: pr.number, title: pr.title, url: pr.url, draft: pr.draft, checks: pr.checks, review: pr.review } : null,
      };
    });
    const time = (b: BranchInfo) => (b.committedAt ? Date.parse(b.committedAt) : 0) || 0;
    branches.sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || time(b) - time(a) || a.name.localeCompare(b.name));
    return { accountId, repoId, repoName: job.fullName, defaultBranch: defaultName, branches, truncated, complete: options.all };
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
