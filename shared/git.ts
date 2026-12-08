/** Shapes for the Git features, shared by the server and the web app. No secrets live here. */

export type FileState = 'modified' | 'added' | 'deleted' | 'renamed' | 'copied' | 'typechange' | 'untracked' | 'conflicted';

export interface StatusEntry {
  path: string;
  /** The old name, for a rename or copy. */
  origPath?: string;
  /** The state in the index (staged), or null. */
  index: FileState | null;
  /** The state in the working folder (not staged), or null. */
  worktree: FileState | null;
  /** Both sides changed it and Git needs a decision. `conflictKind` is Git's two-letter code (UU, AA, DU, ...). */
  conflict: boolean;
  conflictKind?: string;
  submodule: boolean;
}

export type InProgress = 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'bisect';

export interface GitStatus {
  /** The branch name, or null when HEAD is detached. */
  branch: string | null;
  detached: boolean;
  /** The commit HEAD points at, or null in a repository with no commits yet. */
  head: string | null;
  hasCommits: boolean;
  upstream: string | null;
  ahead: number;
  behind: number;
  entries: StatusEntry[];
  /** True when there were too many changed files to list them all. */
  truncated: boolean;
  inProgress: InProgress | null;
  /** Where a rebase is, for "step 2 of 5". */
  step?: { current: number; total: number };
}

export interface RefLabel {
  name: string;
  type: 'head' | 'branch' | 'remote' | 'tag';
  current?: boolean;
}

export interface Commit {
  sha: string;
  short: string;
  parents: string[];
  author: string;
  email: string;
  date: string;
  subject: string;
  refs: RefLabel[];
}

export interface DiffLine {
  type: 'context' | 'add' | 'del' | 'meta';
  text: string;
}

export interface DiffHunk {
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
}

export interface DiffFile {
  path: string;
  oldPath?: string;
  status: 'modified' | 'added' | 'deleted' | 'renamed';
  binary: boolean;
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
}

export interface Diff {
  files: DiffFile[];
  /** True when the diff was too large and has been cut short. */
  truncated: boolean;
}

export interface CommitDetail extends Commit {
  body: string;
  committer: string;
  committedAt: string;
  diff: Diff;
}

export interface Branch {
  name: string;
  sha: string;
  upstream: string | null;
  ahead: number;
  behind: number;
  gone: boolean;
  current: boolean;
  remote: boolean;
  subject: string;
  date: string;
}

export interface Tag {
  name: string;
  sha: string;
  annotated: boolean;
  subject: string;
}

export interface Stash {
  index: number;
  ref: string;
  sha: string;
  message: string;
  date: string;
}

export interface Remote {
  name: string;
  fetchUrl: string;
  pushUrl: string;
}

export interface ReflogEntry {
  sha: string;
  selector: string;
  message: string;
  date: string;
}

export interface BlameLine {
  line: number;
  sha: string;
  author: string;
  date: string;
  text: string;
}

export interface Submodule {
  path: string;
  sha: string;
  state: 'ok' | 'uninitialized' | 'modified' | 'conflict';
  describe: string;
}

export interface Worktree {
  path: string;
  head: string;
  branch: string | null;
  bare: boolean;
  detached: boolean;
  locked: boolean;
}

export interface UndoSnapshot {
  ref: string;
  sha: string;
  message: string;
  date: string;
}

export interface Identity {
  name: string | null;
  email: string | null;
}

/** One Git command the app ran, for the operation log. Secrets are removed from it. */
export interface Operation {
  id: number;
  at: string;
  command: string;
  ok: boolean;
  code: number | null;
  stdout: string;
  stderr: string;
  ms: number;
  write: boolean;
}

export interface RepoLink {
  accountId: string | null;
  /** The provider's repository, "owner/name", when the remote is on a host you are signed in to. */
  fullName: string | null;
  host: string | null;
  remote: string | null;
  /** Several signed-in accounts use this host: pick one. */
  candidates: string[];
}

export interface LocalRepo {
  id: string;
  path: string;
  name: string;
  link: RepoLink;
  /** The folder is gone or is no longer a repository. */
  missing: boolean;
}

export interface WorkflowHit {
  name: string;
  file: string;
  provider: 'github' | 'gitlab';
  /** `will` when the trigger clearly matches; `may` when it could not be decided. */
  certainty: 'will' | 'may';
  /** The name or file looks like a deploy or release. A guess from the words, and labelled as one. */
  looksLikeDeploy: boolean;
  why: string;
}

export interface PushPreview {
  branch: string | null;
  remote: string | null;
  upstream: string | null;
  /** Commits that would be sent. */
  commits: Commit[];
  files: string[];
  toDefaultBranch: boolean;
  workflows: WorkflowHit[];
  /** Things the preview could not read, in words. */
  notes: string[];
}

export interface RunOnCommit {
  id: string;
  workflow: string;
  status: string;
  url: string;
  repoId: string;
  accountId: string;
}

/** What the Code view can do in this app. Browser mode has no Git at all. */
export interface GitInfo {
  version: string | null;
  lfs: boolean;
}

/** A command that may stop half way for a decision: a merge with conflicts, a rebase at an "edit" step. */
export interface StepOutcome {
  stopped: boolean;
  message: string;
}

export interface ConflictVersions {
  path: string;
  /** The common ancestor, the version in HEAD, and the version being brought in. Null where that side has no such file. */
  base: string | null;
  current: string | null;
  incoming: string | null;
  /** The file as it is now, with <<<<<<< markers. */
  working: string | null;
  binary: boolean;
}

export interface TrashBatch {
  id: string;
  date: string;
  files: string[];
}

export interface LfsInfo {
  installed: boolean;
  patterns: string[];
}

export type GitConfig = Record<string, { local: string | null; effective: string | null }>;

/** What the server sends back when a risky action needs the person's yes first. */
export interface ConfirmRequest {
  title: string;
  detail: string;
  /** When set, the person must type exactly this to go ahead. */
  typed: string | null;
  preview: PushPreview | null;
}

/** One change for the server to make. The server checks every field; this is only the envelope. */
export interface GitAction {
  type: string;
  [field: string]: unknown;
}

export interface LogQuery {
  limit?: number;
  skip?: number;
  ref?: string;
  all?: boolean;
  path?: string;
  search?: string;
  author?: string;
}
