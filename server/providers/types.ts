import type { ValidatorCache } from './http';
import type { Problem, ProviderKind, PullRequest, RepoInfo, RunDetail, RunSummary } from '../../shared/types';

export interface Credentials {
  baseUrl: string;
  token: string;
  /** What this account's lists last said, so a list that has not changed is not downloaded again. Per account. */
  cache?: ValidatorCache;
}

export interface Identity {
  login: string;
  name: string | null;
  avatarUrl: string | null;
  scopes: string[] | null;
}

export interface RepoRef {
  id: string;
  fullName: string;
}

/** What a provider returns: the service adds the account and the watched flag. */
export type RepoBase = Omit<RepoInfo, 'accountId' | 'watched'>;
export type PullRequestBase = Omit<PullRequest, 'accountId'>;
export type RunBase = Omit<RunSummary, 'accountId' | 'defaultBranch' | 'version' | 'failure'>;
export type RunDetailBase = Omit<RunDetail, 'accountId' | 'defaultBranch' | 'version' | 'failure'>;

/** What a branch's newest commit says, in the words a list needs. */
export interface CommitBrief {
  author: string;
  subject: string;
  committedAt: string | null;
}

export interface BranchBase {
  name: string;
  sha: string;
  protected: boolean;
  /** Null when the provider's list does not carry it (GitHub's does not). */
  commit: CommitBrief | null;
}

export interface Provider {
  kind: ProviderKind;
  defaultBaseUrl: string;
  verify(credentials: Credentials): Promise<Identity>;
  listRepos(credentials: Credentials): Promise<RepoBase[]>;
  listRuns(credentials: Credentials, repo: RepoRef, limit: number): Promise<RunBase[]>;
  getRun(credentials: Credentials, repo: RepoRef, runId: string): Promise<RunDetailBase>;
  /** The paths of the files that can say a version (see pickVersionFiles) anywhere in the repository at a commit. Empty when the commit is not found. */
  findVersionFiles(credentials: Credentials, repo: RepoRef, ref: string): Promise<string[]>;
  /** The open pull requests (merge requests) of a repository, newest activity first. */
  listPullRequests(credentials: Credentials, repo: RepoRef, limit: number): Promise<PullRequestBase[]>;
  /** The branches of a repository, up to `limit`. */
  listBranches(credentials: Credentials, repo: RepoRef, limit: number): Promise<BranchBase[]>;
  /** One branch with its newest commit, or null when there is no such branch. */
  getBranch(credentials: Credentials, repo: RepoRef, name: string): Promise<BranchBase | null>;
  /** One commit's author, subject and time, or null when it is not found. */
  getCommit(credentials: Credentials, repo: RepoRef, sha: string): Promise<CommitBrief | null>;
  /** How many commits `head` has that `base` does not (ahead) and the other way round (behind). Both are commit ids. Null when either is not found. */
  compare(credentials: Credentials, repo: RepoRef, base: string, head: string): Promise<{ ahead: number; behind: number } | null>;
  /** The text of one file as it was at a commit, or null when there is no such file there. */
  fileAt(credentials: Credentials, repo: RepoRef, ref: string, path: string): Promise<string | null>;
}

export class ProviderError extends Error {
  constructor(
    readonly code: Problem['code'],
    message: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
  }
}
