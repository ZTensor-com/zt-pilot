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

/** Where a failed run went wrong: the first job that failed, the first step in it that failed, and where to read its log. */
export interface Failure {
  job: string;
  step: string | null;
  url: string | null;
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
  /** The version the repository's own files give at this commit: pom.xml, package.json, Gradle, Cargo.toml or pyproject.toml, the first that has one. Null when none does, or it could not be read. */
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
  /** For a run that failed, where it failed. Missing when the run did not fail, or the provider could not be asked. Only the newest failed run of each workflow is looked at. */
  failure?: Failure;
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

/** What the checks on a pull request's latest commit say. */
export type ChecksState = 'passing' | 'failing' | 'pending' | 'none';
/** Where the review of a pull request stands. GitLab does not say who approved, so it never reports `approved` there. */
export type ReviewState = 'approved' | 'changes-requested' | 'review-required' | 'none';

/** An open pull request (GitHub) or merge request (GitLab), read-only. */
export interface PullRequest {
  /** The number people use for it, unique within its repository. */
  id: string;
  accountId: string;
  repoId: string;
  repoName: string;
  provider: ProviderKind;
  number: number;
  title: string;
  author: string;
  /** The branch with the changes. */
  branch: string;
  /** The branch they would go into. */
  base: string;
  draft: boolean;
  createdAt: string;
  updatedAt: string;
  url: string;
  checks: ChecksState;
  review: ReviewState;
}

export interface PullRequests {
  pulls: PullRequest[];
  problems: Problem[];
  fetchedAt: string;
  watched: number;
}

/** The newest run on one branch, whatever its workflow. */
export interface BranchRun {
  id: string;
  workflow: string;
  status: RunStatus;
  createdAt: string;
  url: string;
}

/** The open pull request (merge request) whose changes are on one branch. */
export interface BranchPull {
  number: number;
  title: string;
  url: string;
  draft: boolean;
  checks: ChecksState;
  review: ReviewState;
}

/** One branch of a repository. What could not be read is null, never a guess. */
export interface BranchInfo {
  name: string;
  sha: string;
  isDefault: boolean;
  protected: boolean;
  committedAt: string | null;
  author: string | null;
  subject: string | null;
  /** The version the repository's own files give at this branch's newest commit. */
  version: string | null;
  /** Commits on this branch that the default branch does not have, and the other way round. Null for the default branch itself. */
  ahead: number | null;
  behind: number | null;
  run: BranchRun | null;
  pull: BranchPull | null;
}

export interface RepoBranches {
  accountId: string;
  repoId: string;
  repoName: string;
  defaultBranch: string;
  /** The default branch first, then the newest commit first. */
  branches: BranchInfo[];
  /** There were more branches than are listed. */
  truncated: boolean;
  /** Every branch was asked for. False when only the default branch was. */
  complete: boolean;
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
