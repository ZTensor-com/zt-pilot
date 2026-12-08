/** Shapes shared by the server and the web app. No secrets live here: a token never leaves the server. */

export type ProviderKind = 'github' | 'gitlab';

/** What a workflow run is doing, the same words for GitHub Actions and GitLab pipelines. */
export type RunStatus = 'queued' | 'running' | 'waiting' | 'success' | 'failed' | 'cancelled' | 'skipped';

export interface AccountInfo {
  id: string;
  provider: ProviderKind;
  /** The API root, for self-hosted GitLab or GitHub Enterprise. */
  baseUrl: string;
  login: string;
  name: string | null;
  avatarUrl: string | null;
  addedAt: string;
  /** Token permissions the provider reported, when it does (GitHub classic tokens). */
  scopes: string[] | null;
}

export interface RepoInfo {
  accountId: string;
  /** GitHub: "owner/name". GitLab: the numeric project id. */
  id: string;
  fullName: string;
  description: string | null;
  private: boolean;
  archived: boolean;
  defaultBranch: string;
  pushedAt: string | null;
  url: string;
  watched: boolean;
}

export interface RunSummary {
  /** Unique within its repository. */
  id: string;
  accountId: string;
  repoId: string;
  repoName: string;
  provider: ProviderKind;
  workflow: string;
  /** The commit subject, or the pull request title. */
  title: string;
  branch: string;
  /** The repository's default branch, so a failure there can be told from one on a feature branch. */
  defaultBranch: string;
  sha: string;
  /** The version in the repository's pom.xml at this commit. Null when there is no pom.xml, no version in it, or it could not be read. */
  version: string | null;
  event: string;
  actor: string;
  status: RunStatus;
  createdAt: string;
  startedAt: string | null;
  /** Wall time from start to the last update, once it has finished. Null while it is still going. */
  durationMs: number | null;
  attempt: number;
  url: string;
}

export interface StepInfo {
  name: string;
  status: RunStatus;
  startedAt: string | null;
  durationMs: number | null;
}

export interface JobInfo {
  id: string;
  name: string;
  /** GitLab stage; GitHub has none. */
  stage: string | null;
  status: RunStatus;
  startedAt: string | null;
  completedAt: string | null;
  steps: StepInfo[];
  url: string | null;
}

export interface RunDetail extends RunSummary {
  jobs: JobInfo[];
}

export interface Problem {
  accountId: string;
  /** Empty when the whole account is the problem. */
  repoName: string;
  code: 'unauthorized' | 'forbidden' | 'rate-limited' | 'not-found' | 'network' | 'bad-response';
  message: string;
}

export interface Activity {
  runs: RunSummary[];
  problems: Problem[];
  fetchedAt: string;
  /** How many repositories are watched, so an empty list can say why. */
  watched: number;
}

export interface AppState {
  /** The Code view (local repositories and Git) is available. True only in the desktop app. */
  git: boolean;
  accounts: AccountInfo[];
  watched: number;
  oauth: {
    /** Signing in with GitHub needs the client ID of an OAuth app: set when the server started ("env") or saved from the page ("saved"). */
    github: { configured: boolean; source: 'env' | 'saved' | 'built-in' | null };
  };
}

/** A sign-in that is waiting for the person to approve on github.com. The device code stays on the server. */
export interface SignInFlow {
  id: string;
  userCode: string;
  verificationUri: string;
  expiresAt: string;
}

export type SignInResult = { status: 'pending' } | { status: 'done'; account: AccountInfo } | { status: 'denied' | 'expired' } | { status: 'error'; message: string };
