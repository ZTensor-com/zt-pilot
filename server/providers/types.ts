import type { Problem, ProviderKind, RepoInfo, RunDetail, RunSummary } from '../../shared/types';

export interface Credentials {
  baseUrl: string;
  token: string;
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
export type RunBase = Omit<RunSummary, 'accountId' | 'defaultBranch'>;
export type RunDetailBase = Omit<RunDetail, 'accountId' | 'defaultBranch'>;

export interface Provider {
  kind: ProviderKind;
  defaultBaseUrl: string;
  verify(credentials: Credentials): Promise<Identity>;
  listRepos(credentials: Credentials): Promise<RepoBase[]>;
  listRuns(credentials: Credentials, repo: RepoRef, limit: number): Promise<RunBase[]>;
  getRun(credentials: Credentials, repo: RepoRef, runId: string): Promise<RunDetailBase>;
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
